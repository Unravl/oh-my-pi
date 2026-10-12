/**
 * Pure projection of a plan's latest review record into the plan overlay's fork header slot
 * (the one Council uses). Row 0 is always the headline: the overlay collapses to it when space
 * is short. Every row is sanitized and bounded to `width`.
 */
import { visibleWidth } from "@oh-my-pi/pi-tui";
import { replaceTabs, truncateToWidth } from "@oh-my-pi/pi-tui/render/render-utils";
import { type ThemeColor, theme } from "@oh-my-pi/pi-tui/theme";
import { sanitizeText } from "@oh-my-pi/pi-utils";
import type { PlanReviewSeverity, PlanReviewVerdict } from "./schema";
import type { PlanReviewRecord } from "./store";

const MAX_HEADER_ROWS = 12;

export const PLAN_REVIEW_VERDICT_COLORS: Readonly<Record<PlanReviewVerdict, ThemeColor>> = {
	ready: "success",
	revise: "warning",
	rethink: "error",
};

export const PLAN_REVIEW_SEVERITY_COLORS: Readonly<Record<PlanReviewSeverity, ThemeColor>> = {
	critical: "error",
	high: "warning",
	medium: "accent",
	low: "muted",
};

/** One display line: control characters stripped, tabs expanded, line breaks collapsed. */
export function planReviewInline(value: string): string {
	return replaceTabs(sanitizeText(value))
		.replace(/\s*\n\s*/g, " ")
		.trim();
}

function headline(record: PlanReviewRecord, tail: string): string {
	const verdict = record.report?.verdict ?? "ready";
	return [
		theme.bold(theme.fg("accent", "Plan review")),
		theme.fg("dim", planReviewInline(record.reviewerModel)),
		theme.fg(PLAN_REVIEW_VERDICT_COLORS[verdict], verdict),
		theme.fg("dim", tail),
	].join(theme.fg("dim", theme.sep.dot));
}

/** Cap detail rows so the whole block stays within {@link MAX_HEADER_ROWS}, with a `… k more` row. */
function capRows(details: string[]): string[] {
	const budget = MAX_HEADER_ROWS - 1;
	if (details.length <= budget) return details;
	const shown = details.slice(0, budget - 1);
	return [...shown, theme.fg("dim", `… ${details.length - shown.length} more`)];
}

export function renderPlanReviewHeader(record: PlanReviewRecord, width: number): string[] {
	const safeWidth = Number.isFinite(width) ? Math.max(1, Math.trunc(width)) : 1;
	if (record.status === "failed") {
		const suffix = " — press v to retry";
		const room = Math.max(1, safeWidth - visibleWidth(`Plan review failed: ${suffix}`));
		const error = truncateToWidth(planReviewInline(record.error ?? "") || "unknown error", room);
		return [truncateToWidth(theme.fg("error", `Plan review failed: ${error}${suffix}`), safeWidth)];
	}
	if (record.status === "cancelled") {
		return [truncateToWidth(theme.fg("warning", "Plan review cancelled — press v to run it again"), safeWidth)];
	}

	const report = record.report;
	if (!report) return [];
	const count = report.findings.length;
	if (count === 0) {
		const rows = [headline(record, "no issues found")];
		for (const strength of report.strengths.slice(0, 3)) {
			rows.push(`${theme.fg("success", "+")} ${planReviewInline(strength)}`);
		}
		return rows.map(row => truncateToWidth(row, safeWidth));
	}

	const findingsLabel = `${count} finding${count === 1 ? "" : "s"}`;
	const triage = record.triage;
	if (!triage) {
		const details = report.findings.map(
			finding =>
				`${theme.fg("dim", "•")} ${finding.id} ${theme.fg(PLAN_REVIEW_SEVERITY_COLORS[finding.severity], finding.severity)}  ${planReviewInline(finding.title)}`,
		);
		return [headline(record, `${findingsLabel} (triage not recorded)`), ...capRows(details)].map(row =>
			truncateToWidth(row, safeWidth),
		);
	}

	const verdictById = new Map(triage.items.map(item => [item.id, item]));
	const accepted = report.findings.filter(finding => verdictById.get(finding.id)?.verdict === "accepted");
	const rejected = report.findings.filter(finding => verdictById.get(finding.id)?.verdict === "rejected");
	const details = [
		...accepted.map(finding => {
			const note = planReviewInline(verdictById.get(finding.id)?.note ?? "");
			return `${theme.fg("success", "✓")} ${finding.id} ${theme.fg(PLAN_REVIEW_SEVERITY_COLORS[finding.severity], finding.severity)}  ${planReviewInline(finding.title)}${note ? theme.fg("muted", ` — ${note}`) : ""}`;
		}),
		...rejected.map(finding => {
			const note = planReviewInline(verdictById.get(finding.id)?.note ?? "");
			return theme.fg(
				"dim",
				`✗ ${finding.id} ${finding.severity}  ${planReviewInline(finding.title)}${note ? ` — ${note}` : ""}`,
			);
		}),
	];
	return [
		headline(record, `${findingsLabel}: ${accepted.length} applied, ${rejected.length} rejected`),
		...capRows(details),
	].map(row => truncateToWidth(row, safeWidth));
}

/** Note row for a completed review whose plan was edited afterwards (after its triage, when recorded). */
export function renderPlanReviewStaleRow(width: number): string {
	return truncateToWidth(
		theme.fg("warning", "Plan edited since this review — press v to review it again"),
		Number.isFinite(width) ? Math.max(1, Math.trunc(width)) : 1,
	);
}
