/**
 * Local-fork additions to {@link SlashCommandRuntime} (`./types`), declared by module augmentation so
 * the upstream interface stays untouched.
 */
import type { CouncilDemoScenario } from "../council/demo";
import type { SlashCommandRuntime } from "./types";

declare module "./types" {
	interface SlashCommandRuntime {
		/** Open the council roles configuration UI when the host provides one (TUI only). */
		openCouncilConfig?: () => Promise<void> | void;
		/** Keep the current transport turn open until background command work settles. */
		holdTurn?: (task: Promise<void>) => void;
		/**
		 * The host lets the user converse with Main while a `/council` run is live (the TUI), so Main
		 * planning has no turn budget. Absent means bounded planning.
		 */
		councilConversational?: boolean;
		/** Play a mock council (`/council demo`) on the host's council surfaces (TUI only). */
		playCouncilDemo?: (scenario: CouncilDemoScenario) => Promise<void> | void;
	}
}

/** The fork-added runtime callbacks and flags. */
export type ForkSlashCommandRuntime = Pick<
	SlashCommandRuntime,
	"openCouncilConfig" | "holdTurn" | "councilConversational" | "playCouncilDemo"
>;
