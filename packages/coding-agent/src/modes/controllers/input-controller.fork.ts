/**
 * Fork-local Council input handling for {@link InputController}. `input-controller.ts` keeps only
 * thin `FORK(council)` hooks that call into this module.
 */
import type { InteractiveModeContext } from "../types";

/**
 * Editor notice for a submission that Council's owned adjudication turn pushed
 * behind itself. Steering would splice the text into the judging turn.
 */
const COUNCIL_ADJUDICATION_DEFERRAL_NOTICE =
	"Council is judging findings; your message will be delivered after this turn";

/**
 * Streaming behavior for Main-bound Enter submissions. Council owns Main's streaming turn while it
 * adjudicates findings, and a steer splices user text straight into that judging turn, so every
 * Main-bound path (skill commands, free text, image-bearing prompts, and the idle-to-streaming race
 * inside `startPendingSubmission`) resolves to follow-up instead — including a submission that
 * races Council's turn acquisition. Local-only bash, python, and extension commands run immediately
 * and keep their current semantics.
 */
export function councilStreamingBehavior(ctx: InteractiveModeContext): "steer" | "followUp" {
	return ctx.councilController?.isCouncilAdjudicating() ? "followUp" : "steer";
}

/**
 * One-line editor notice for a submission deferred behind Council's owned adjudication turn.
 * Called only from the paths that actually queue, so local-only bash, python, and extension
 * commands stay silent.
 */
export function noteCouncilDeferral(ctx: InteractiveModeContext, behavior: "steer" | "followUp"): void {
	if (behavior === "steer") return;
	ctx.showStatus(COUNCIL_ADJUDICATION_DEFERRAL_NOTICE);
}

/**
 * Once Council has reserved Main's streaming turn for adjudication, Esc cancels the run rather
 * than leaving coordinator state behind. Returns whether Esc was consumed.
 */
export function cancelAdjudicatingCouncil(ctx: InteractiveModeContext): boolean {
	const council = ctx.councilController;
	if (!council?.isCouncilAdjudicating()) return false;
	council.cancelCouncilRun();
	return true;
}

/**
 * Expand-key handling while a Council run is live. When its pane is on screen the key belongs to
 * the pane alone: resizing every transcript block underneath a HUD the user is trying to read is
 * not what the keystroke meant. A live run also lifts the hidden-tool-activity refusal. Returns
 * whether the key was consumed; global behavior is unchanged whenever no Council run is live.
 */
export function toggleCouncilExpansion(
	ctx: InteractiveModeContext,
	tools: { setToolsExpanded(expanded: boolean): void },
): boolean {
	const council = ctx.councilController;
	if (!council?.hasActiveCouncil()) return false;
	if (ctx.councilPane?.isActive()) {
		council.togglePaneExpanded();
		return true;
	}
	if (!ctx.hideToolActivity) return false;
	tools.setToolsExpanded(!ctx.toolOutputExpanded);
	ctx.showStatus(`Tool output expansion: ${ctx.toolOutputExpanded ? "enabled" : "disabled"}`);
	return true;
}
