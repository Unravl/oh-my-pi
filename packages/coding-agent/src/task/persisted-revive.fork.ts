/**
 * Fork-local cold-revive options, spread last into `createAgentSession` by
 * `persisted-revive.ts`.
 */
import type { AgentRef } from "../registry/agent-registry";
import type { CreateAgentSessionOptions } from "../sdk";
import type { PersistedSessionInit } from "../session/session-manager";

/**
 * FORK(council): a restricted contract keeps an explicitly granted `lsp` tool (read-only);
 * pinned models revive without auth substitution; inspect-only refs stay transcript-only.
 */
export function forkReviveSessionOptions(
	init: PersistedSessionInit,
	ref: AgentRef,
	enableLsp: boolean,
): Partial<CreateAgentSessionOptions> {
	const restrictToolNames = init.restrictToolNames === true;
	return {
		enableLsp: enableLsp && (!restrictToolNames || init.tools.includes("lsp")),
		lspReadOnly: restrictToolNames || undefined,
		pinModel: init.pinModel,
		inspectOnly: ref.inspectOnly,
		...(init.pinModel ? { modelPatternAuthFallback: undefined } : undefined),
	};
}
