/**
 * Fork-local Council integration for the ACP agent. `acp-agent.ts` keeps only
 * thin `FORK(council)` hooks that call into this module.
 *
 * A `/council` builtin starts a paid multi-model run and hands the command a
 * completion promise through `holdTurn`. The ACP prompt turn stays open until
 * that run settles (or the turn is cancelled), so the `session/prompt` response
 * is only sent once Council published its outcome.
 */
import { logger } from "@oh-my-pi/pi-utils";
import type { PromptResponse } from "@oh-my-pi/pi-utils/acp";
import {
	peekCouncilCoordinatorForSession,
	quiesceAndReleaseCouncilForSessionTransition,
} from "../../council/coordinator";
import { isCouncilTerminalState } from "../../council/state";
import type { AgentSession } from "../../session/agent-session";

/** Identity/lifecycle view of an ACP managed session record's prompt slot. */
interface AcpPromptSlot {
	readonly promptTurn: object | undefined;
}

/** Lifecycle flags of an ACP prompt turn the deferred finish consults. */
interface AcpPromptTurn {
	readonly settled: boolean;
	readonly cancelRequested: boolean;
}

/** Callbacks into the ACP agent's private turn machinery. */
interface AcpPromptFinishHooks {
	/** Drain in-flight prompt event handlers so the response cannot overtake its own updates. */
	waitForEventHandlers: () => Promise<void>;
	/** Upstream settlement: resolve/reject the ACP prompt and free the turn slot. */
	settle: (response: PromptResponse | undefined, error: unknown) => void;
}

/** Accumulated finish request of a turn whose settlement is in flight. */
interface PendingFinish {
	response: PromptResponse | undefined;
	error: unknown;
}

/** Held Council run per managed session record. */
const heldRuns = new WeakMap<object, Promise<void>>();
/** Per prompt turn: resolved when the turn is cancelled, releasing a held finish. */
const holdCancellations = new WeakMap<object, PromiseWithResolvers<void>>();
/** Per prompt turn: finish requests recorded once settlement started. */
const pendingFinishes = new WeakMap<object, PendingFinish>();

function holdCancellation(promptTurn: object): PromiseWithResolvers<void> {
	let cancellation = holdCancellations.get(promptTurn);
	if (!cancellation) {
		cancellation = Promise.withResolvers<void>();
		holdCancellations.set(promptTurn, cancellation);
	}
	return cancellation;
}

/**
 * Own the Council lifecycle for a managed session (new, loaded, resumed, and
 * forked all funnel through the caller) synchronously, before extensions or MCP
 * servers can start a run. Installed on the AgentSession rather than the record,
 * so an extension-driven in-place `record.session.newSession()` is covered by
 * the same callback. `setSessionBeforeSwitchReconciler` is single-slot; this is
 * the only ACP install.
 */
export function ownAcpCouncilLifecycle(session: AgentSession): void {
	session.setSessionBeforeSwitchReconciler?.(() => quiesceAndReleaseCouncilForSessionTransition(session));
}

/** `holdTurn` runtime callback body: keep the prompt turn open until the held run settles. */
export function holdAcpCouncilTurn(record: object, task: Promise<void>, ownsTurn: boolean): void {
	const held = task.catch((error: unknown) => {
		logger.warn("ACP council run failed", { error });
	});
	if (!ownsTurn) return;
	heldRuns.set(record, held);
	void held.then(() => {
		if (heldRuns.get(record) === held) heldRuns.delete(record);
	});
}

/**
 * Turn-scoped, deferred ACP prompt finish. A finish request from a stale turn
 * never settles its successor. Settlement waits for a held `/council` run (or
 * the turn's cancellation) and, unless cancelled, the in-flight prompt event
 * handlers. While settlement is pending, a `cancelled` response wins over any
 * other and the first error wins.
 */
export function finishAcpPromptTurn(
	record: AcpPromptSlot,
	promptTurn: AcpPromptTurn | undefined,
	response: PromptResponse | undefined,
	error: unknown,
	hooks: AcpPromptFinishHooks,
): void {
	if (!promptTurn || record.promptTurn !== promptTurn || promptTurn.settled) return;
	const pending = pendingFinishes.get(promptTurn);
	if (pending) {
		if (
			response !== undefined &&
			(response.stopReason === "cancelled" || pending.response?.stopReason !== "cancelled")
		) {
			pending.response = response;
		}
		if (error !== undefined && pending.error === undefined) pending.error = error;
		return;
	}
	const finish: PendingFinish = { response, error };
	pendingFinishes.set(promptTurn, finish);
	void settleAfterCouncil(record, promptTurn, finish, hooks);
}

async function settleAfterCouncil(
	record: AcpPromptSlot,
	promptTurn: AcpPromptTurn,
	finish: PendingFinish,
	hooks: AcpPromptFinishHooks,
): Promise<void> {
	if (record.promptTurn !== promptTurn) return;
	const held = heldRuns.get(record);
	if (held) await Promise.race([held, holdCancellation(promptTurn).promise]);
	if (record.promptTurn !== promptTurn) return;
	if (!promptTurn.cancelRequested) await hooks.waitForEventHandlers();
	if (record.promptTurn !== promptTurn) return;
	if (heldRuns.get(record) === held) heldRuns.delete(record);
	hooks.settle(finish.response, finish.error);
}

/**
 * Cancel any active Council run for a cancelled prompt turn and release a held
 * finish. The returned promise joins the bounded cancel-cleanup barrier;
 * failures are also logged.
 */
export function cancelAcpCouncilTurn(record: object, promptTurn: object, session: AgentSession): Promise<void> {
	holdCancellation(promptTurn).resolve();
	// Lookup-only: cancelling a turn must never *construct* a coordinator. A
	// session that never ran Council has nothing to cancel, and building an
	// idle one here would register a binding that outlives the cancelled turn.
	const coordinator = peekCouncilCoordinatorForSession(session, session.sessionManager.getSessionId());
	const councilCleanup = !coordinator
		? Promise.resolve()
		: coordinator.executionInFlight
			? coordinator.cancelForSessionTransition()
			: coordinator.snapshot && !isCouncilTerminalState(coordinator.snapshot.state)
				? coordinator.cancel().then(() => undefined)
				: Promise.resolve();
	void councilCleanup.catch((error: unknown) => {
		logger.warn("ACP council cancel failed", { error });
	});
	heldRuns.delete(record);
	return councilCleanup;
}

/** A disposed record's pending finish must not wait on its held Council run. */
export function releaseAcpCouncilRun(record: object): void {
	heldRuns.delete(record);
}
