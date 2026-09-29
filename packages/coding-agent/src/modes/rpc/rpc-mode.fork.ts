/**
 * Fork-local Council integration for RPC mode. `rpc-mode.ts` keeps only thin
 * `FORK(council)` hooks that call into this module.
 *
 * `/council` starts a paid multi-model run and hands the command handler a
 * completion promise. Awaiting that promise inside the serial RPC command queue
 * would park every later frame behind it, so `abort`, `/council cancel`,
 * `new_session`, `switch_session`, `branch`, `handoff`, and stdin EOF could not
 * be processed until the run finished, making a paid run uncancellable over the
 * protocol.
 *
 * Instead the correlated `prompt` response is deferred: the prompt handler
 * registers the held task against the response object it produced, the input
 * dispatcher's `output` hands that response to {@link RpcCouncilFork} and
 * returns immediately, and a tracked background operation emits the frame once
 * the hold settles. The held completion already carries the command's terminal
 * output, so normal settlement writes that output before the response. Clients
 * MUST correlate by `id`: a later command's response can and will overtake a
 * held one.
 */
import { logger } from "@oh-my-pi/pi-utils";
import { quiesceAndReleaseCouncilForSessionTransition } from "../../council/coordinator";
import type { AgentSession } from "../../session/agent-session";
import type { RpcResponse } from "./rpc-types";

type RpcFrameOutput = (frame: object) => void;

interface RpcCouncilShutdownCoordinator {
	track(task: Promise<void>): void;
}

/** Bounded pre-drain Council quiescence, keyed by the owning shutdown coordinator. */
const shutdownPreparation = new WeakMap<object, () => Promise<void>>();

/**
 * Run the RPC shutdown sequence with Council quiescence ahead of it.
 *
 * A deferred `/council` response operation only settles once the run stops, so
 * quiescence has to be requested before the coordinator drains or the drain
 * would wait forever on the very run it is trying to end. The returned promise
 * never rejects: nothing awaits the settlement-triggered check, so failures
 * (including a rejected disposal carrying a captured transition error) are
 * logged instead of leaking a rejected promise.
 */
export async function runRpcShutdownSequence(coordinator: object, sequence: () => Promise<void>): Promise<void> {
	try {
		await shutdownPreparation.get(coordinator)?.();
		await sequence();
	} catch (error) {
		logger.error("RPC shutdown sequence failed", { error: String(error) });
	}
}

/** Per-prompt handle for a `/council` turn held past the command response. */
export interface RpcCouncilPromptHold {
	/** `holdTurn` runtime callback for the builtin slash-command dispatcher. */
	readonly holdTurn: (task: Promise<void>) => void;
	/** Whether the dispatched builtin held its turn. */
	readonly held: boolean;
	/**
	 * Owe `response` until the held run settles, then run `complete` (which
	 * defers `prompt_result` to the next tick, behind the held response).
	 */
	respond(response: RpcResponse, complete: () => void): RpcResponse;
}

/** Council lifecycle owner for one RPC session. */
export class RpcCouncilFork {
	// Keyed by response identity so a concurrently settling `bash` frame can
	// never claim (or clear) the prompt's registration.
	readonly #holds = new WeakMap<object, Promise<void>>();
	readonly #abandoned = Promise.withResolvers<void>();
	readonly #session: AgentSession;
	#quiesceCall: Promise<void> | undefined;
	#emit: RpcFrameOutput | undefined;
	#flushOutput: (() => Promise<void>) | undefined;
	#track: ((operation: Promise<void>) => void) | undefined;

	/**
	 * Own the Council lifecycle before anything can start a run. Constructed
	 * first, ahead of the ready frame and extension initialization, so no
	 * `new_session`, `switch_session`, `branch`, `handoff`, or disposal can change
	 * the session identity while a coordinator is still bound to the old one.
	 * Single-slot by contract: RPC installs exactly this callback, once.
	 */
	constructor(session: AgentSession) {
		this.#session = session;
		session.setSessionBeforeSwitchReconciler?.(() => quiesceAndReleaseCouncilForSessionTransition(session));
	}

	/**
	 * Wire the response barrier into the input dispatcher and the shutdown
	 * coordinator. Wraps `deps.output` so a held prompt response is emitted on a
	 * tracked background operation; every ordinary frame is written inline.
	 */
	connect(options: {
		deps: { output: RpcFrameOutput };
		shutdownCoordinator: RpcCouncilShutdownCoordinator;
		/** Resolve once the ordered stdout queue has drained through the last written frame. */
		flushOutput: () => Promise<void>;
	}): void {
		const { deps, shutdownCoordinator } = options;
		const output = deps.output;
		this.#emit = output;
		this.#flushOutput = options.flushOutput;
		this.#track = operation => shutdownCoordinator.track(operation);
		deps.output = frame => {
			if (!this.#defer(frame)) output(frame);
		};
		shutdownPreparation.set(shutdownCoordinator, () => this.quiesce());
	}

	/** Start tracking a possible `/council` hold for one `prompt` command. */
	beginPrompt(): RpcCouncilPromptHold {
		let heldRun: Promise<void> | undefined;
		return {
			holdTurn: task => {
				// Keep the serial RPC queue free for cancellation and session changes.
				heldRun = task.catch((error: unknown) => {
					logger.warn("RPC council run failed", { error: String(error) });
				});
			},
			get held() {
				return heldRun !== undefined;
			},
			respond: (response, complete) => {
				this.#hold(response, (heldRun ?? Promise.resolve()).then(complete));
				return response;
			},
		};
	}

	/**
	 * Bounded Council quiescence for terminal teardown (latched). Runs before
	 * owed response operations are drained; if it misses its deadline the held
	 * responses are abandoned so the client still gets its correlated frames and
	 * shutdown cannot deadlock.
	 */
	quiesce(): Promise<void> {
		this.#quiesceCall ??= this.#runQuiesce();
		return this.#quiesceCall;
	}

	async #runQuiesce(): Promise<void> {
		try {
			await quiesceAndReleaseCouncilForSessionTransition(this.#session);
		} catch (error) {
			logger.error("Council did not settle before RPC teardown deadline", { error: String(error) });
			// Only on failure: a run that stopped cleanly still owes its terminal
			// command output ahead of the response, and abandoning would race it.
			this.#abandoned.resolve();
		}
	}

	/**
	 * Whatever happens to the run, the client still gets its correlated response
	 * rather than a silently dropped frame. A failed run is logged, never turned
	 * into a protocol error, because the command already reported its own outcome
	 * through command output.
	 */
	#hold(response: object, task: Promise<void>): void {
		this.#holds.set(
			response,
			task.catch((error: unknown) => {
				logger.warn("RPC council run failed", { error: String(error) });
			}),
		);
	}

	/** Take ownership of a held response, emitting it on a tracked background operation. */
	#defer(frame: object): boolean {
		const held = this.#holds.get(frame);
		const emit = this.#emit;
		const flushOutput = this.#flushOutput;
		const track = this.#track;
		if (!held || !emit || !flushOutput || !track) return false;
		this.#holds.delete(frame);
		const operation = (async () => {
			await Promise.race([held, this.#abandoned.promise]);
			emit(frame);
			await flushOutput();
		})();
		track(operation);
		return true;
	}
}
