/**
 * Local-fork additions to {@link SlashCommandRuntime} (`./types`), declared by module augmentation so
 * the upstream interface stays untouched.
 */
import type { SlashCommandRuntime } from "./types";

declare module "./types" {
	interface SlashCommandRuntime {
		/** Open the council roles configuration UI when the host provides one (TUI only). */
		openCouncilConfig?: () => Promise<void> | void;
		/** Keep the current transport turn open until background command work settles. */
		holdTurn?: (task: Promise<void>) => void;
	}
}

/** The fork-added runtime callbacks. */
export type ForkSlashCommandRuntime = Pick<SlashCommandRuntime, "openCouncilConfig" | "holdTurn">;
