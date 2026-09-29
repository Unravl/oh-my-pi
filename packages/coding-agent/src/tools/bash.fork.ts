/**
 * Local-fork live-timeout support for `./bash`: streamed bash updates carry the command's
 * start time so the TUI can render a live `Wall:` elapsed footer (upstream PR #9475).
 */
import type { AgentToolUpdateCallback } from "@oh-my-pi/pi-agent-core";
import type { BashToolDetails } from "@oh-my-pi/pi-tui/tools/bash";

/** Wrap `onUpdate` so every streamed update's details carry `startedAtMs` (captured now). */
export function withStartedAtMs(
	onUpdate: AgentToolUpdateCallback<BashToolDetails> | undefined,
): AgentToolUpdateCallback<BashToolDetails> | undefined {
	if (!onUpdate) return undefined;
	const startedAtMs = Date.now();
	return update => {
		onUpdate({
			...update,
			details: { startedAtMs, ...update.details },
		});
	};
}
