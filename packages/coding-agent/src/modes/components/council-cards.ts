/**
 * Single construction site for council transcript cards, shared by the two render paths that
 * replay session messages: `UiHelpers.addMessageToChat` (the live transcript) and
 * `ChatTranscriptBuilder.#appendCustomMessage` (rebuilt / fullscreen-hub transcripts). Both used
 * to hand-maintain the same two-branch rendering and drifted — the rebuild path's summary loader
 * was a throwing stub, so a council card viewed from the agent hub never hydrated even though the
 * hub had a same-root session to load from.
 */
import { type AgentMessage } from "@oh-my-pi/pi-agent-core";
import { COUNCIL_RUN_MESSAGE_TYPE, COUNCIL_SUMMARY_MESSAGE_TYPE } from "../../council/events";
import type { CustomMessage } from "../../session/messages";
import {
	CouncilRunEventComponent,
	type CouncilRunEventDetails,
	type CouncilRunStatsLoader,
} from "./council-run-message";
import {
	CouncilSummaryComponent,
	type CouncilSummaryDetails,
	type CouncilSummaryManifestLoader,
} from "./council-summary";

/**
 * Loaders a transcript renderer pins to the session that produced the council messages. Both are
 * optional: a caller with genuinely no session/root (collab guest, detached selectors) omits them
 * and the cards degrade to their bounded fallback states.
 */
export interface CouncilCardLoaders {
	/** Durable manifest hydration for summary cards; absent → the card settles into its fallback state. */
	summaryLoader?: CouncilSummaryManifestLoader;
	/** Live stats re-derivation for terminal run-event cards; absent → the persisted projection stands alone. */
	statsLoader?: CouncilRunStatsLoader;
	/** Opens a council member's transcript from a summary card's native `history://` row; absent → rows stay text. */
	openTranscript?: (agentId: string) => void;
}

/**
 * The immediate provider-context summary card, wired for durable hydration.
 *
 * A missing loader becomes the bounded throwing loader, so the card renders its "manifest access
 * unavailable" state instead of silently skipping hydration — the one place that fallback is
 * decided, for both render paths.
 */
export function createCouncilSummaryCard(
	message: CustomMessage<CouncilSummaryDetails>,
	summaryLoader: CouncilSummaryManifestLoader | undefined,
	requestRender: () => void,
	openTranscript?: (agentId: string) => void,
): CouncilSummaryComponent {
	const loader: CouncilSummaryManifestLoader =
		summaryLoader ??
		(async () => {
			throw new Error("Council manifest access is unavailable");
		});
	return new CouncilSummaryComponent(message, loader, requestRender, undefined, openTranscript);
}

/** The run-lifecycle card; a terminal event re-derives stats when a loader is available. */
export function createCouncilRunEventCard(
	message: CustomMessage<CouncilRunEventDetails>,
	statsLoader: CouncilRunStatsLoader | undefined,
	requestRender: () => void,
): CouncilRunEventComponent {
	return new CouncilRunEventComponent(message, statsLoader, requestRender);
}

/**
 * Dispatcher behind the host's `getCustomComponent` injection hook: rebuilt transcripts (agent
 * hub, fullscreen viewer) no longer know council message types — they ask the host, which answers
 * here. Undefined for every non-council custom message, leaving the built-in dispatch untouched.
 */
export function createCouncilCard(
	message: Extract<AgentMessage, { role: "custom" | "hookMessage" }>,
	loaders: CouncilCardLoaders,
	requestRender: () => void,
): CouncilSummaryComponent | CouncilRunEventComponent | undefined {
	if (message.role !== "custom") return undefined;
	if (message.customType === COUNCIL_SUMMARY_MESSAGE_TYPE) {
		return createCouncilSummaryCard(
			message as CustomMessage<CouncilSummaryDetails>,
			loaders.summaryLoader,
			requestRender,
			loaders.openTranscript,
		);
	}
	if (message.customType === COUNCIL_RUN_MESSAGE_TYPE) {
		return createCouncilRunEventCard(
			message as CustomMessage<CouncilRunEventDetails>,
			loaders.statsLoader,
			requestRender,
		);
	}
	return undefined;
}
