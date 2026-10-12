/**
 * FORK(council): full-width header rows above the plan body (council run
 * summary). Kept out of the upstream `plan-review-overlay.ts`, which only calls
 * these hooks.
 */
import { formatKeyHint } from "../app-keybindings";
import { divider, row, topBorder } from "../chrome/overlay-box";
import { ansi, keyed } from "../native/describe";
import type { NativeNode } from "../native/node";
import type { NativeHint } from "../native/overlay";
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

/**
 * Native renderings registered against a `header` rows array (by identity). The rows stay the
 * ANSI projection; a host that owns a semantic view of the same header (the council stats block)
 * registers it here so Tern draws that instead of pasting pre-rendered rows.
 */
const nativeHeaders = new WeakMap<readonly string[], NativeNode>();
/** The described header per rows array, so `describe()` returns one node object per header. */
const describedHeaders = new WeakMap<readonly string[], NativeNode>();

/** Register `native` as the native rendering of exactly `rows`; returns `rows` unchanged. */
export function withNativePlanReviewHeader(rows: readonly string[], native: NativeNode): readonly string[] {
	nativeHeaders.set(rows, native);
	describedHeaders.delete(rows);
	return rows;
}

/**
 * The native header above the plan: the registered semantic node for `options.header`, else its
 * ANSI rows as an `ansi` block (so a host without a native view still shows its header), else none.
 */
export function describePlanReviewHeader(options: PlanReviewOverlayOptions): NativeNode | undefined {
	const rows = options.header;
	if (!rows || rows.length === 0) return undefined;
	const cached = describedHeaders.get(rows);
	if (cached) return cached;
	const native = nativeHeaders.get(rows);
	const described = native
		? keyed(native, "forkHeader")
		: keyed(ansi(rows.join("\n"), { role: "omp.plan.header" }), "forkHeader");
	describedHeaders.set(rows, described);
	return described;
}

/** FORK(plan-review): the "Validate plan" choice and the hotkey that commits it from any region. */
export const PLAN_REVIEW_VALIDATE_OPTION = "Validate plan";
export const PLAN_REVIEW_VALIDATE_KEY = "v";

/** Index of an enabled "Validate plan" option when `keyData` is its hotkey; otherwise `undefined`. */
export function planReviewValidateIndex(
	options: readonly string[],
	disabled: ReadonlySet<number>,
	keyData: string,
): number | undefined {
	if (keyData !== PLAN_REVIEW_VALIDATE_KEY) return undefined;
	const index = options.indexOf(PLAN_REVIEW_VALIDATE_OPTION);
	return index >= 0 && !disabled.has(index) ? index : undefined;
}

/** Terminal footer fragment for the hotkey; empty when the option is not offered. */
export function planReviewValidateHelp(options: readonly string[]): string[] {
	return options.includes(PLAN_REVIEW_VALIDATE_OPTION) ? [`${formatKeyHint(PLAN_REVIEW_VALIDATE_KEY)} validate`] : [];
}

/** Native keycap hint for the hotkey; `undefined` when the option is not offered. */
export function planReviewValidateHint(options: readonly string[]): NativeHint | undefined {
	return options.includes(PLAN_REVIEW_VALIDATE_OPTION)
		? { keys: [PLAN_REVIEW_VALIDATE_KEY], label: "validate" }
		: undefined;
}
