/**
 * Fork-local subagent executor extensions. `executor.ts` keeps only thin
 * `FORK(<id>)` hooks that call into this module; the added `ExecutorOptions`
 * fields come from module augmentation.
 *
 * - council: restricted-tool children, model pinning, prewalk suppression,
 *   transcript-only (`inspectOnly`) children, auth-fallback, advisor-spend and
 *   spawned-subagent-spend accounting.
 * - irc: an owner blocked awaiting a woken peer's reply receives that reply
 *   over IRC instead of a duplicate async-result wake job.
 * - advisor-marker: advised children are stamped once the built session
 *   proves a live advisor.
 */
import type { AgentMessage } from "@oh-my-pi/pi-agent-core";
import type { AgentProgress, SingleResult, TaskToolDetails } from "@oh-my-pi/pi-tui/tools/task";
import type { Settings } from "../config/settings";
import {
	type AgentAdvisorSelection,
	type ModelLookupRegistry,
	resolveModelOverride,
	resolveModelOverrideWithAuthFallback,
} from "../config/model-resolver";
import type { ModelRegistry } from "../config/model-registry";
import { IrcBus } from "../irc/bus";
import { cfgLoadoutSubagentAdvisors } from "../loadout/settings";
import type { CreateAgentSessionOptions, CreateAgentSessionResult } from "../sdk";
import type { AgentSession } from "../session/agent-session";
import type { ExecutorOptions } from "./executor";
import "./types.fork";

declare module "./executor" {
	interface ExecutorOptions {
		/** Transcript-only capability persisted on the AgentRef and session contract. */
		inspectOnly?: boolean;
		/** Keep the requested model fixed; suppress auth, prewalk, and retry-chain substitutions. */
		pinModel?: boolean;
		/** Ignore agent and settings prewalk configuration for this invocation. */
		suppressPrewalk?: boolean;
		/**
		 * Opt a {@link restrictToolNames} child into a live advisor. Without it a restricted child
		 * forces `advisor.enabled: false`. Either way the advisor's tool slate is clamped to the
		 * child's own allowlist, so the restriction stays a complete capability boundary.
		 */
		advisor?: boolean;
	}
}

/**
 * Settings overrides for a restricted-tool child, spread after upstream's advisor overrides.
 * A restricted tool surface is a complete capability boundary by default: no independently
 * tooled/modelled side agents. An explicit `advisor` opt-in re-enables one (and
 * `createAgentSession` clamps its tools to the child's allowlist); the agent-selected advisor
 * model is not applied, so the child keeps the parent's model roles. Async execution is off, so
 * any `task` spawns the child is allowed return inline — a restricted child has no `wait`, and a
 * background result landing after its terminal yield would invalidate a strict structured result.
 */
export function restrictedChildAdvisorOverrides(
	options: ExecutorOptions,
	advisorSelection: AgentAdvisorSelection | undefined,
	settings: Settings,
): Record<string, unknown> | undefined {
	if (!options.restrictToolNames) return undefined;
	return {
		"advisor.enabled": restrictedChildAdvisorOptIn(options, settings),
		"async.enabled": false,
		...(advisorSelection?.model ? { modelRoles: settings.getModelRoles() } : undefined),
	};
}

/** FORK(loadout): blanket on/off for unrestricted spawns; beats per-agent `task.agentAdvisor`. */
export function subagentAdvisorOverride(settings: Settings): "on" | "off" | undefined {
	const value = cfgLoadoutSubagentAdvisors.get(settings);
	return value === "inherit" ? undefined : value;
}

/** FORK(loadout): restricted-child opt-in — an explicit spawn decision wins, else the loadout blanket. */
export function restrictedChildAdvisorOptIn(options: ExecutorOptions, settings: Settings): boolean {
	if (options.advisor !== undefined) return options.advisor;
	return cfgLoadoutSubagentAdvisors.get(settings) === "on";
}

/** FORK(loadout): the advisor contract persisted in `session_init`, matching what the child actually runs. */
export function persistedSubagentAdvisor(
	options: ExecutorOptions,
	selection: AgentAdvisorSelection | undefined,
	settings: Settings,
): string | undefined {
	if (options.restrictToolNames) return restrictedChildAdvisorOptIn(options, settings) ? "on" : undefined;
	return selection ? (selection.model ?? "on") : undefined;
}

/** Model resolution honoring `pinModel`: a pinned child resolves only its first pattern, with no auth fallback. */
export async function resolvePinnableModelOverride(
	pinModel: boolean | undefined,
	modelPatterns: string[],
	parentActiveModelPattern: string | undefined,
	modelRegistry: ModelLookupRegistry & Pick<ModelRegistry, "getApiKey">,
	settings?: Settings,
	sessionId?: string,
) {
	if (pinModel) {
		return { ...resolveModelOverride(modelPatterns.slice(0, 1), modelRegistry, settings), authFallbackUsed: false };
	}
	return resolveModelOverrideWithAuthFallback(
		modelPatterns,
		parentActiveModelPattern,
		modelRegistry,
		settings,
		sessionId,
	);
}

/** Extra `createAgentSession` options for a (fresh or revived) subagent. */
export function forkSubagentSessionOptions(options: ExecutorOptions): Partial<CreateAgentSessionOptions> {
	return {
		inspectOnly: options.inspectOnly,
		...(options.pinModel
			? { pinModel: true, modelPatternAuthFallback: undefined, modelPatternFallbackRole: undefined }
			: undefined),
	};
}

/**
 * Stamp progress from the built session: the advisor marker (only the built session knows whether
 * the advisor-role model resolved) and the model finally chosen by a deferred resolution.
 */
export async function applyCreatedSubagentSession(
	sessionPromise: Promise<CreateAgentSessionResult>,
	progress: AgentProgress,
	flushProgress: () => void,
): Promise<void> {
	const { session, deferredModelResolution } = await sessionPromise;
	// Optional-called so a partial session stand-in reports nothing rather than failing the spawn.
	const advisorActive = session.isAdvisorActive?.() === true;
	if (advisorActive) progress.advisor = true;
	if (deferredModelResolution) {
		progress.resolvedModel = deferredModelResolution.resolvedSelector;
		progress.authFallbackUsed = deferredModelResolution.authFallbackUsed;
		const deferredContextWindow = deferredModelResolution.resolvedModel.contextWindow;
		if (deferredContextWindow !== null && deferredContextWindow > 0) {
			progress.contextWindow = deferredContextWindow;
		}
	}
	if (deferredModelResolution || advisorActive) flushProgress();
}

/** Advisor spend per run, keyed by the run monitor's progress object. */
const advisorUsageByRun = new WeakMap<AgentProgress, NonNullable<SingleResult["advisorUsage"]>>();
/** Spend of the subagents a run spawned via `task`, keyed like {@link advisorUsageByRun}. */
const subagentUsageByRun = new WeakMap<AgentProgress, NonNullable<SingleResult["subagentUsage"]>>();

/**
 * Read the child's side ledgers, which `progress` never sees: its advisor's stats and the settled
 * results of every subagent it spawned via `task` (each already carrying its own advisor and nested
 * spend). Called from salvage capture — the last point the session is alive on every settle path —
 * so a caller can reconcile what the child actually spent instead of billing invisible models.
 */
export function captureAdvisorUsage(progress: AgentProgress, session: AgentSession): void {
	try {
		const stats = session.getAdvisorStats?.();
		if (stats && (stats.messages.assistant !== 0 || stats.tokens.total !== 0 || stats.cost !== 0)) {
			advisorUsageByRun.set(progress, {
				requests: stats.messages.assistant,
				tokens: stats.tokens.input + stats.tokens.output + stats.tokens.cacheWrite,
				cost: stats.cost,
			});
		}
	} catch {
		// Advisor accounting is best-effort; a disposed or advisor-less session reports nothing.
	}
	try {
		const usage = sumSpawnedSubagentUsage(session.messages);
		if (usage) subagentUsageByRun.set(progress, usage);
	} catch {
		// Subagent accounting is best-effort; a disposed session reports nothing.
	}
}

/** Total spend across the `task` tool results in a child transcript, or undefined when it spawned nothing. */
function sumSpawnedSubagentUsage(
	messages: readonly AgentMessage[],
): NonNullable<SingleResult["subagentUsage"]> | undefined {
	let spawned = false;
	let requests = 0;
	let tokens = 0;
	let cost = 0;
	for (const message of messages) {
		if (message.role !== "toolResult" || message.toolName !== "task") continue;
		const results = (message.details as Partial<TaskToolDetails> | undefined)?.results;
		if (!Array.isArray(results)) continue;
		for (const result of results) {
			spawned = true;
			requests +=
				finite(result.requests) + finite(result.advisorUsage?.requests) + finite(result.subagentUsage?.requests);
			tokens += finite(result.tokens) + finite(result.advisorUsage?.tokens) + finite(result.subagentUsage?.tokens);
			cost +=
				finite(result.usage?.cost.total) + finite(result.advisorUsage?.cost) + finite(result.subagentUsage?.cost);
		}
	}
	return spawned ? { requests, tokens, cost } : undefined;
}

function finite(value: number | undefined): number {
	return value !== undefined && Number.isFinite(value) ? value : 0;
}

/** Council accounting fields appended to a settled run's {@link SingleResult}. */
export function forkRunResultFields(
	progress: AgentProgress,
): Pick<SingleResult, "authFallbackUsed" | "advisorUsage" | "subagentUsage"> {
	return {
		authFallbackUsed: progress.authFallbackUsed,
		advisorUsage: advisorUsageByRun.get(progress),
		subagentUsage: subagentUsageByRun.get(progress),
	};
}

/** Council contract fields persisted in `session_init` for faithful revival. */
export function forkSessionInitFields(options: ExecutorOptions, progress: AgentProgress) {
	return {
		authFallbackUsed: progress.authFallbackUsed,
		inspectOnly: options.inspectOnly || undefined,
		pinModel: options.pinModel || undefined,
	};
}

/**
 * Sticky per-wake decision: when the owner woke this peer and still awaits its answer, the
 * accepted yield is relayed to the owner's IRC waiter instead of a parent-owned wake job,
 * avoiding duplicate delivery. If the wait ends before relay, the bus delivers a normal message.
 */
export function createIrcWakeReplyLatch(
	peerId: string,
): (ownerId: string | undefined, sources: readonly { from: string }[]) => boolean {
	let claimed = false;
	return (ownerId, sources) => {
		if (claimed) return true;
		if (!ownerId) return false;
		claimed = sources.some(source => source.from === ownerId) && IrcBus.global().hasAwaitedReply(ownerId, peerId);
		return claimed;
	};
}
