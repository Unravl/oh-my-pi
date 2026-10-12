/**
 * Local-fork extensions of `createAgentSession` (`./sdk`): pinned council models, inspect-only
 * agents, the council ToolSession hooks, the advisor tool ceiling (no `task`; restricted sessions'
 * allowlists), and the deferred model resolution reported to subagent task rows (upstream PR #9124).
 */
import type { Model } from "@oh-my-pi/pi-ai";
import { formatModelSelectorValue } from "@oh-my-pi/pi-tui/overlays/model-selector";
import type { ConfiguredThinkingLevel } from "@oh-my-pi/pi-tui/thinking";
import { formatModelStringWithRouting } from "./config/model-resolver";
import type { CouncilCoordinatorHost } from "./council/coordinator";
import type { CreateAgentSessionOptions } from "./sdk";
import type { Tool, ToolSession } from "./tools";
import { normalizeToolNames } from "./tools/builtin-names";

/** Final resolution details for a model selector deferred until extension discovery. */
export interface DeferredModelResolution {
	/** Concrete selector chosen after extension providers and auth fallback resolve. */
	resolvedSelector: string;
	/** Concrete model selected for the session. */
	resolvedModel: Model;
	/** Whether credential probing substituted the authenticated fallback selector. */
	authFallbackUsed: boolean;
}

declare module "./sdk" {
	interface CreateAgentSessionOptions {
		/**
		 * Keep the selected model fixed for the session; suppress deferred auth substitution,
		 * retry-chain routing, usage-aware fallback, and intrinsic provider fallback.
		 */
		pinModel?: boolean;
		/** Transcript-only capability: callers may inspect this agent but cannot contact or control it. */
		inspectOnly?: boolean;
	}
	interface CreateAgentSessionResult {
		/** Final metadata when {@link CreateAgentSessionOptions.modelPattern} was resolved after extension discovery. */
		deferredModelResolution?: DeferredModelResolution;
	}
}

/** A pinned model never takes the deferred auth-fallback selector or a fallback-role substitute. */
export function withPinnedModelOptions(options: CreateAgentSessionOptions): CreateAgentSessionOptions {
	if (!options.pinModel) return options;
	return { ...options, modelPatternAuthFallback: undefined, modelPatternFallbackRole: undefined };
}

export function buildDeferredModelResolution(
	selectedModel: Model,
	explicitThinkingLevel: ConfiguredThinkingLevel | undefined,
	authFallbackUsed: boolean,
): DeferredModelResolution {
	return {
		resolvedSelector: formatModelSelectorValue(formatModelStringWithRouting(selectedModel), explicitThinkingLevel),
		resolvedModel: selectedModel,
		authFallbackUsed,
	};
}

/**
 * Council ToolSession hooks. `getHost` is lazy: the owning `AgentSession` is assigned after the
 * ToolSession literal, and the council must never be reachable from a half-constructed session.
 */
export function councilToolSessionHooks(
	getHost: () => CouncilCoordinatorHost | undefined,
): Pick<ToolSession, "peekCouncilHandler" | "setCouncilHandler" | "getCouncilHost"> {
	return {
		peekCouncilHandler: () => getHost()?.session.peekCouncilHandler(),
		setCouncilHandler: handler => getHost()?.session.setCouncilHandler(handler),
		getCouncilHost: getHost,
	};
}

/**
 * Advisor tool slate filter. `task` never passes: spawning is never an advisor's capability, even
 * when a restricted session's allowlist names it for the session itself. A restricted session's
 * allowlist is otherwise a hard ceiling: the advisor roster is user configuration (`advisor.tools`
 * may name `write`/`edit`/`bash`), so without the clamp an opt-in advisor would smuggle
 * capabilities past the restriction it runs inside. `advise` is added by the advisor runtime
 * itself and always survives.
 */
export function advisorToolCeiling(
	restrictToolNames: boolean,
	toolNames: string[] | undefined,
): (tool: Tool) => boolean {
	if (!restrictToolNames) return tool => tool.name !== "task";
	const ceiling = new Set(toolNames ? normalizeToolNames(toolNames) : []);
	ceiling.delete("task");
	return tool => ceiling.has(tool.name);
}
