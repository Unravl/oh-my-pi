/**
 * Fork-local AgentSession construction inputs, added by module augmentation.
 */
import type { ToolSession } from "../tools";

/**
 * FORK(council): immutable per-session policy for model changes initiated by recovery or
 * usage routing. Explicit user-driven model changes remain available.
 */
export interface ModelSwitchPolicy {
	readonly allowAutomaticSwitches: boolean;
}

declare module "./agent-session-types" {
	interface AgentSessionConfig {
		/** FORK(council): exact ToolSession assembled by the SDK and shared by every mounted tool. */
		toolSession?: ToolSession;
		/** FORK(council): construction-time policy for automatic model substitution. Defaults to allowed. */
		modelSwitchPolicy?: Readonly<ModelSwitchPolicy>;
	}
}
