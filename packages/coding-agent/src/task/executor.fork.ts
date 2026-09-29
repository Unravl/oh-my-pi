/**
 * Fork-local subagent executor extensions. `executor.ts` keeps only thin
 * `FORK(<id>)` hooks that call into this module; the added `ExecutorOptions`
 * fields come from module augmentation.
 *
 * - council: restricted-tool children, model pinning, prewalk suppression,
 *   transcript-only (`inspectOnly`) children, auth-fallback and advisor-spend
 *   accounting.
 * - irc: an owner blocked awaiting a woken peer's reply receives that reply
 *   over IRC instead of a duplicate async-result wake job.
 * - advisor-marker: advised children are stamped once the built session
 *   proves a live advisor.
 */
import type { AgentProgress, SingleResult } from "@oh-my-pi/pi-tui/tools/task";
import type { Settings } from "../config/settings";
import {
	type AgentAdvisorSelection,
	type ModelLookupRegistry,
	resolveModelOverride,
	resolveModelOverrideWithAuthFallback,
} from "../config/model-resolver";
import type { ModelRegistry } from "../config/model-registry";
import { IrcBus } from "../irc/bus";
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
 * model is not applied, so the child keeps the parent's model roles.
 */
export function restrictedChildAdvisorOverrides(
	options: ExecutorOptions,
	advisorSelection: AgentAdvisorSelection | undefined,
	settings: Settings,
): Record<string, unknown> | undefined {
	if (!options.restrictToolNames) return undefined;
	return {
		"advisor.enabled": options.advisor === true,
		...(advisorSelection?.model ? { modelRoles: settings.getModelRoles() } : undefined),
	};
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

/**
 * Read the child's advisor ledger, which `progress` never sees. Called from salvage capture —
 * the last point the session is alive on every settle path — so a caller that opted the child
 * into an advisor can reconcile what it actually spent instead of billing an invisible model.
 */
export function captureAdvisorUsage(progress: AgentProgress, session: AgentSession): void {
	try {
		const stats = session.getAdvisorStats?.();
		if (!stats || (stats.messages.assistant === 0 && stats.tokens.total === 0 && stats.cost === 0)) return;
		advisorUsageByRun.set(progress, {
			requests: stats.messages.assistant,
			tokens: stats.tokens.input + stats.tokens.output + stats.tokens.cacheWrite,
			cost: stats.cost,
		});
	} catch {
		// Advisor accounting is best-effort; a disposed or advisor-less session reports nothing.
	}
}

/** Council accounting fields appended to a settled run's {@link SingleResult}. */
export function forkRunResultFields(progress: AgentProgress): Pick<SingleResult, "authFallbackUsed" | "advisorUsage"> {
	return { authFallbackUsed: progress.authFallbackUsed, advisorUsage: advisorUsageByRun.get(progress) };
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
