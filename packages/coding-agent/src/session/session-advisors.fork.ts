/**
 * Fork-local advisor display helpers (advisor model labels with effort).
 */
import type { ThinkingLevel } from "@oh-my-pi/pi-agent-core";
import type { Model } from "@oh-my-pi/pi-ai";
import { formatRetryFallbackSelector } from "./retry-fallback-chains";

declare module "./session-advisors" {
	interface PerAdvisorStat {
		/** FORK(advisor-marker): live clamped thinking effort, so two advisors on one model stay distinct. */
		effort?: ThinkingLevel;
	}
}

/**
 * FORK(advisor-marker): display selector for one advisor: routed `provider/id[@upstream]` plus
 * `:<effort>` when the model exposes a controllable effort. Routed instances stay distinct
 * (`#advisorRuntimeSignature` already treats them as different advisors), so a plain
 * `formatModelString` would wrongly collapse them.
 */
export function formatAdvisorModelLabel(model: Model, effort: ThinkingLevel | undefined): string {
	return formatRetryFallbackSelector(model, effort);
}
