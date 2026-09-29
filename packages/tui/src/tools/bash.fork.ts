/**
 * FORK(live-timeout): ticking `Wall: Ns` in the bash stats footer while the
 * command is still running (upstream PR #9475). Drop this file and its hooks in
 * `bash.ts` once upstream lands the feature.
 */
import type { Theme } from "../theme";
import type { BashToolDetails } from "./bash";

declare module "./bash" {
	interface BashToolDetails {
		/** Epoch ms when the command started; source of the live `Wall:` footer on partial rows. */
		startedAtMs?: number;
	}
}

/** Whole seconds since the command started, or undefined once final (or when the start is unknown). */
export function bashLiveWallSeconds(details: BashToolDetails | undefined, isPartial: boolean): number | undefined {
	const startedAtMs = details?.startedAtMs;
	if (!isPartial || details?.wallTimeMs !== undefined) return undefined;
	if (typeof startedAtMs !== "number" || !Number.isFinite(startedAtMs)) return undefined;
	return Math.floor(Math.max(0, Date.now() - startedAtMs) / 1000);
}

/** Stats parts that follow the wall-time slot; the live `Wall:` goes before the first of them. */
const AFTER_WALL = /^(?:Timeout|Artifact|Exit):/;

/**
 * The stats footer with the live `Wall:` part in the slot a final wall time would
 * occupy (after background/service parts, before timeout/artifact/exit), styled
 * like upstream's footer line.
 */
export function formatBashLiveWallFooter(statsParts: readonly string[], seconds: number, uiTheme: Theme): string {
	const parts = [...statsParts];
	const index = parts.findIndex(part => AFTER_WALL.test(part));
	parts.splice(index < 0 ? parts.length : index, 0, `Wall: ${seconds}s`);
	return uiTheme.fg("dim", `${uiTheme.format.bracketLeft}${parts.join(" | ")}${uiTheme.format.bracketRight}`);
}
