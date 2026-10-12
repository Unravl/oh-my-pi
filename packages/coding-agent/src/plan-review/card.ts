/**
 * Transcript card for the `plan-review-findings` custom message: the review the main agent was
 * asked to triage. Rendered from `details`, never from the model-facing `content`, so the card is
 * identical live and on a transcript rebuild.
 */
import { type Component, Spacer, Text } from "@oh-my-pi/pi-tui";
import { DynamicBorder } from "@oh-my-pi/pi-tui/chrome/dynamic-border";
import { TranscriptBlock } from "@oh-my-pi/pi-tui/chrome/transcript-container";
import { replaceTabs } from "@oh-my-pi/pi-tui/render/render-utils";
import { theme } from "@oh-my-pi/pi-tui/theme";
import { isRecord, sanitizeText } from "@oh-my-pi/pi-utils";
import type { CustomMessage } from "../session/messages";
import { PLAN_REVIEW_SEVERITY_COLORS, PLAN_REVIEW_VERDICT_COLORS, planReviewInline } from "./header";
import { PLAN_REVIEW_SEVERITIES, type PlanReviewReport, parsePersistedPlanReviewReport } from "./schema";

export const PLAN_REVIEW_FINDINGS_MESSAGE_TYPE = "plan-review-findings";

export interface PlanReviewFindingsDetails {
	reviewId: string;
	planFilePath: string;
	title: string;
	reviewerModel: string;
	/** Reviewer subagent id; `history://<agentId>` reaches its transcript. */
	agentId?: string;
	report: PlanReviewReport;
}

/** Decode persisted `details`; undefined when malformed (the generic custom-message renderer then shows `content`). */
function parseDetails(details: unknown): PlanReviewFindingsDetails | undefined {
	if (!isRecord(details)) return undefined;
	const { reviewId, planFilePath, title, reviewerModel, agentId } = details;
	if (typeof reviewId !== "string" || typeof planFilePath !== "string" || typeof title !== "string") return undefined;
	if (typeof reviewerModel !== "string") return undefined;
	const report = parsePersistedPlanReviewReport(details.report);
	if (!report) return undefined;
	return {
		reviewId,
		planFilePath,
		title,
		reviewerModel,
		...(typeof agentId === "string" && agentId ? { agentId } : {}),
		report,
	};
}

/** Bordered findings card, or undefined when `details` does not decode. */
export function createPlanReviewFindingsCard(message: CustomMessage<unknown>): Component | undefined {
	const details = parseDetails(message.details);
	if (!details) return undefined;
	const { report } = details;
	const dot = theme.fg("dim", theme.sep.dot);

	const counts = PLAN_REVIEW_SEVERITIES.map(severity => ({
		severity,
		count: report.findings.filter(finding => finding.severity === severity).length,
	}))
		.filter(entry => entry.count > 0)
		.map(entry => theme.fg(PLAN_REVIEW_SEVERITY_COLORS[entry.severity], `${entry.count} ${entry.severity}`));
	const headline = [
		theme.bold(theme.fg("accent", "Plan review")),
		theme.fg("dim", planReviewInline(details.reviewerModel)),
		theme.fg(PLAN_REVIEW_VERDICT_COLORS[report.verdict], report.verdict),
		counts.length > 0 ? counts.join(theme.fg("dim", ", ")) : theme.fg("success", "no findings"),
	].join(dot);

	const card = new TranscriptBlock();
	card.addChild(new DynamicBorder());
	card.addChild(new Text(headline, 1, 0));
	card.addChild(
		new Text(
			theme.fg(
				"muted",
				`${planReviewInline(details.title)}${theme.sep.dot}${planReviewInline(details.planFilePath)}`,
			),
			1,
			0,
		),
	);
	card.addChild(new Spacer(1));
	// Multi-line text keeps its line breaks; controls stripped and tabs expanded.
	card.addChild(new Text(replaceTabs(sanitizeText(report.summary)), 1, 0));

	for (const finding of report.findings) {
		card.addChild(new Spacer(1));
		card.addChild(
			new Text(
				`${theme.bold(finding.id)} ${theme.fg(PLAN_REVIEW_SEVERITY_COLORS[finding.severity], finding.severity)}${dot}${theme.fg("dim", finding.category)} — ${planReviewInline(finding.title)}`,
				1,
				0,
			),
		);
		card.addChild(new Text(theme.fg("muted", replaceTabs(sanitizeText(finding.recommendation))), 3, 0));
	}

	if (report.strengths.length > 0) {
		card.addChild(new Spacer(1));
		card.addChild(new Text(theme.fg("dim", "Strengths"), 1, 0));
		for (const strength of report.strengths) {
			card.addChild(new Text(`${theme.fg("success", "+")} ${planReviewInline(strength)}`, 1, 0));
		}
	}

	if (details.agentId) {
		card.addChild(new Spacer(1));
		card.addChild(new Text(theme.fg("dim", `Transcript: history://${planReviewInline(details.agentId)}`), 1, 0));
	}
	card.addChild(new DynamicBorder());
	return card;
}
