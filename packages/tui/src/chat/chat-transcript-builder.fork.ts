/**
 * FORK(council): host-injected custom-message components for rebuilt
 * transcripts (agent hub, transcript viewer), so they render council cards
 * without knowing council message types.
 */
import type { AgentMessage } from "@oh-my-pi/pi-agent-core";
import type { Component } from "../tui";
import type { ChatTranscriptBuilderDeps } from "./chat-transcript-builder";

export type CustomTranscriptMessage = Extract<AgentMessage, { role: "custom" | "hookMessage" }>;
export type CustomComponentFactory = (message: CustomTranscriptMessage) => Component | undefined;

declare module "./chat-transcript-builder" {
	interface ChatTranscriptBuilderDeps {
		/**
		 * Host-specific custom-message components (e.g. council cards). Called for every
		 * displayed custom/hook message before the built-in dispatch; returning a component
		 * short-circuits the built-ins.
		 */
		getCustomComponent?: CustomComponentFactory;
	}
}

/** Append the host's component for `message`, if it supplies one; true when the built-ins must be skipped. */
export function appendInjectedCustomMessage(
	deps: ChatTranscriptBuilderDeps,
	container: { addChild(component: Component): void },
	message: CustomTranscriptMessage,
): boolean {
	const component = deps.getCustomComponent?.(message);
	if (!component) return false;
	container.addChild(component);
	return true;
}
