/**
 * Plan review records: `custom` session entries (never sent to the model) scoped to the current
 * plan-mode epoch. Loading is a pure scan of the leaf branch.
 */
import * as path from "node:path";
import { isRecord } from "@oh-my-pi/pi-utils";
import type { SessionEntry } from "../session/session-entries";
import { type PlanReviewReport, parsePersistedPlanReviewReport } from "./schema";

export const PLAN_REVIEW_ENTRY_TYPE = "plan-review";

export type PlanReviewTriageVerdict = "accepted" | "rejected";

export interface PlanReviewTriageItem {
	id: string;
	verdict: PlanReviewTriageVerdict;
	note: string;
}

export interface PlanReviewTriage {
	items: PlanReviewTriageItem[];
	recordedAt: number;
	/** {@link planContentHash} of the plan when the triage was recorded (the revised plan). */
	planHash?: string;
}

export interface PlanReviewRecord {
	version: 1;
	reviewId: string;
	planFilePath: string;
	title: string;
	trigger: "manual" | "auto";
	status: "completed" | "failed" | "cancelled";
	startedAt: number;
	finishedAt: number;
	reviewerModel: string;
	roleAssigned: boolean;
	agentId?: string;
	report?: PlanReviewReport;
	error?: string;
	triage?: PlanReviewTriage;
	/** {@link planContentHash} of the plan text the reviewer saw. */
	planHash?: string;
}

/** Stable fingerprint of plan text, used to tell whether a review still describes the current plan. */
export function planContentHash(content: string): string {
	return Bun.hash(content).toString(36);
}

/** Session surface the store reads and appends through. */
export interface PlanReviewSessionStore {
	getBranch(): SessionEntry[];
	appendCustomEntry(customType: string, data?: unknown): string;
}

/**
 * Plan identity: internal URLs (`local://…`) compare as trimmed strings; filesystem paths are
 * resolved against the session cwd so `plan.md` and `./plan.md` are one plan.
 */
export function planReviewKey(planFilePath: string, cwd: string): string {
	const trimmed = planFilePath.trim();
	if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) return trimmed;
	return path.resolve(cwd, trimmed);
}

function parseTriage(value: unknown): PlanReviewTriage | undefined {
	if (!isRecord(value) || !Array.isArray(value.items) || typeof value.recordedAt !== "number") return undefined;
	const items: PlanReviewTriageItem[] = [];
	for (const item of value.items) {
		if (!isRecord(item) || typeof item.id !== "string" || typeof item.note !== "string") return undefined;
		if (item.verdict !== "accepted" && item.verdict !== "rejected") return undefined;
		items.push({ id: item.id, verdict: item.verdict, note: item.note });
	}
	const triage: PlanReviewTriage = { items, recordedAt: value.recordedAt };
	if (typeof value.planHash === "string") triage.planHash = value.planHash;
	return triage;
}

/** Decode one persisted record written by some earlier build; undefined when malformed. */
function parsePlanReviewRecord(data: unknown): PlanReviewRecord | undefined {
	if (!isRecord(data) || data.version !== 1) return undefined;
	const { reviewId, planFilePath, title, trigger, status, startedAt, finishedAt, reviewerModel, roleAssigned } = data;
	if (typeof reviewId !== "string" || !reviewId) return undefined;
	if (typeof planFilePath !== "string" || typeof title !== "string" || typeof reviewerModel !== "string") {
		return undefined;
	}
	if (trigger !== "manual" && trigger !== "auto") return undefined;
	if (status !== "completed" && status !== "failed" && status !== "cancelled") return undefined;
	if (typeof startedAt !== "number" || typeof finishedAt !== "number" || typeof roleAssigned !== "boolean") {
		return undefined;
	}
	const record: PlanReviewRecord = {
		version: 1,
		reviewId,
		planFilePath,
		title,
		trigger,
		status,
		startedAt,
		finishedAt,
		reviewerModel,
		roleAssigned,
	};
	if (typeof data.agentId === "string") record.agentId = data.agentId;
	if (typeof data.error === "string") record.error = data.error;
	if (typeof data.planHash === "string") record.planHash = data.planHash;
	if (data.report !== undefined) {
		const report = parsePersistedPlanReviewReport(data.report);
		if (!report) return undefined;
		record.report = report;
	}
	if (status === "completed" && !record.report) return undefined;
	if (data.triage !== undefined) {
		const triage = parseTriage(data.triage);
		if (!triage) return undefined;
		record.triage = triage;
	}
	return record;
}

/**
 * Every valid record of the current plan-mode epoch, oldest review first.
 *
 * The epoch starts after the most recent `mode_change` whose mode is neither `plan` nor
 * `plan_paused` (approval appends `none`). A review re-appended later (triage) supersedes its
 * earlier copy but keeps the review's original position.
 */
export function loadPlanReviewRecords(store: Pick<PlanReviewSessionStore, "getBranch">): PlanReviewRecord[] {
	const branch = store.getBranch();
	const newestFirst: PlanReviewRecord[] = [];
	for (let index = branch.length - 1; index >= 0; index--) {
		const entry = branch[index];
		if (entry.type === "mode_change" && entry.mode !== "plan" && entry.mode !== "plan_paused") break;
		if (entry.type !== "custom" || entry.customType !== PLAN_REVIEW_ENTRY_TYPE) continue;
		const record = parsePlanReviewRecord(entry.data);
		if (record) newestFirst.push(record);
	}
	const byReview = new Map<string, PlanReviewRecord>();
	for (let index = newestFirst.length - 1; index >= 0; index--) {
		const record = newestFirst[index];
		byReview.set(record.reviewId, record);
	}
	return [...byReview.values()];
}

/** Records of one plan in the current epoch, oldest review first. */
export function loadPlanReviewRecordsFor(
	store: Pick<PlanReviewSessionStore, "getBranch">,
	planFilePath: string,
	cwd: string,
): PlanReviewRecord[] {
	const key = planReviewKey(planFilePath, cwd);
	return loadPlanReviewRecords(store).filter(record => planReviewKey(record.planFilePath, cwd) === key);
}

export function appendPlanReviewRecord(
	store: Pick<PlanReviewSessionStore, "appendCustomEntry">,
	record: PlanReviewRecord,
): void {
	store.appendCustomEntry(PLAN_REVIEW_ENTRY_TYPE, record);
}
