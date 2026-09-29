/**
 * FORK(council): full-width header rows above the plan body (council run
 * summary). Kept out of the upstream `plan-review-overlay.ts`, which only calls
 * these hooks.
 */
import { divider, row, topBorder } from "../chrome/overlay-box";
import { theme } from "../theme/index";
import type { PlanReviewOverlayOptions } from "./plan-review-overlay";

declare module "./plan-review-overlay" {
	interface PlanReviewOverlayOptions {
		/** Pre-sanitized, width-bounded rows rendered full-width above the plan body. */
		header?: readonly string[];
		/**
		 * Rows to fall back to when `header` does not fit the terminal's header budget. Defaults to
		 * `header`'s first row, which by convention is its headline; supply this explicitly when the
		 * collapsed form is not simply a prefix.
		 */
		headerCollapsed?: readonly string[];
	}
}

/**
 * The header rows to show: the full `header`, else its collapsed form, whichever
 * first leaves `minBodyRows` of the `availableRows` to the plan body once its
 * closing rule is added. `chromeRows` is what the chosen header costs the body
 * region (0 when none fits).
 */
export function fitPlanReviewHeader(
	options: PlanReviewOverlayOptions,
	availableRows: number,
	minBodyRows: number,
): { rows: readonly string[]; chromeRows: number } {
	const full = options.header ?? [];
	const candidates = [full, options.headerCollapsed ?? full.slice(0, 1)];
	const rows =
		candidates.find(candidate => candidate.length > 0 && availableRows - (candidate.length + 1) >= minBodyRows) ?? [];
	return { rows, chromeRows: rows.length > 0 ? rows.length + 1 : 0 };
}

/**
 * Two-column layout: the header spans the full width, so the columns are opened by
 * its closing rule (a `┬` over the divider) rather than by the top border.
 */
export function renderPlanReviewSplitHeader(
	rows: readonly string[],
	width: number,
	title: string,
	sidebarWidth: number,
): string[] {
	const box = theme.boxRound;
	// Same divider column as overlay-box's `splitDividerCol`: `│ sidebar │ body │` with one-column insets.
	const leftLen = Math.max(0, sidebarWidth + 2);
	const rightLen = Math.max(0, width - 5 - sidebarWidth);
	const open = theme.fg(
		"border",
		box.teeRight + box.horizontal.repeat(leftLen) + box.teeDown + box.horizontal.repeat(rightLen) + box.teeLeft,
	);
	return [topBorder(width, title), ...rows.map(line => row(line, width)), open];
}

/** Single-column layout: header rows under the top border, closed by a plain rule. */
export function renderPlanReviewHeader(rows: readonly string[], width: number): string[] {
	return rows.length > 0 ? [...rows.map(line => row(line, width)), divider(width)] : [];
}
