/**
 * `xd://triage`: the main agent records its verdict on each Plan Reviewer finding here.
 *
 * Stateless: the device reads and appends plan-review records through the session that owns the
 * writing ToolSession, so it works after a resume and needs no handler lifecycle. A subagent's
 * session holds no plan-review records and is therefore refused.
 */
import type { AgentToolResult } from "@oh-my-pi/pi-agent-core";
import { ToolError } from "@oh-my-pi/pi-tui/tools/tool-errors";
import { XD_URL_PREFIX } from "@oh-my-pi/pi-tui/tools/xd-url";
import { isRecord, logger } from "@oh-my-pi/pi-utils";
import { PROPOSE_DEVICE_PATH } from "../tools/resolve";
import type { PlanReviewFinding } from "./schema";
import { readPlanFile } from "../plan-mode/plan-files";
import type { SessionManager } from "../session/session-manager";
import {
	appendPlanReviewRecord,
	loadPlanReviewRecords,
	type PlanReviewSessionStore,
	type PlanReviewTriage,
	type PlanReviewTriageItem,
	planContentHash,
} from "./store";

export const PLAN_TRIAGE_DEVICE_NAME = "triage";
export const PLAN_TRIAGE_DEVICE_PATH = `${XD_URL_PREFIX}${PLAN_TRIAGE_DEVICE_NAME}`;
export const PLAN_TRIAGE_NOTE_MAX_CHARS = 600;

/** `local://<slug>-plan.md` → `<slug>` (what `xd://propose` takes); anything else → the plan title. */
export function proposeSlug(planFilePath: string, title: string): string {
	return /^local:\/\/(.+)-plan\.md$/.exec(planFilePath.trim())?.[1] ?? title;
}

/** Session surface triage needs: the plan-review records plus what resolves `local://` plan paths. */
export type PlanTriageSession = PlanReviewSessionStore &
	Pick<SessionManager, "getArtifactsDir" | "getSessionId" | "getCwd">;

/** Record the agent's triage against the latest reviewed findings of the current plan-mode epoch. */
export async function recordPlanTriage(session: PlanTriageSession, payload: string): Promise<AgentToolResult<unknown>> {
	const target = loadPlanReviewRecords(session).findLast(
		record => record.status === "completed" && (record.report?.findings.length ?? 0) > 0,
	);
	const report = target?.report;
	if (!target || !report) throw new ToolError("No plan review is awaiting triage.");
	const items = parsePlanTriagePayload(payload, report.findings);
	const triage: PlanReviewTriage = { items, recordedAt: Date.now() };
	// The plan as revised for this triage; the plan screen flags later edits against it. Best
	// effort: an unreadable plan only loses that staleness note, never the triage itself.
	try {
		const planContent = await readPlanFile(target.planFilePath, {
			localProtocolOptions: {
				getArtifactsDir: () => session.getArtifactsDir(),
				getSessionId: () => session.getSessionId(),
			},
			cwd: session.getCwd(),
		});
		if (planContent !== null) triage.planHash = planContentHash(planContent);
	} catch (error) {
		logger.debug("Plan triage: plan unreadable for its fingerprint", {
			planFilePath: target.planFilePath,
			error: error instanceof Error ? error.message : String(error),
		});
	}
	appendPlanReviewRecord(session, { ...target, triage });
	const accepted = items.filter(item => item.verdict === "accepted").length;
	const rejected = items.length - accepted;
	const slug = proposeSlug(target.planFilePath, target.title);
	return {
		content: [
			{
				type: "text",
				text: `Triage recorded: ${accepted} accepted, ${rejected} rejected. Revise ${target.planFilePath} if you have not already, then write \`${slug}\` to ${PROPOSE_DEVICE_PATH}.`,
			},
		],
		details: { reviewId: target.reviewId, planFilePath: target.planFilePath, accepted, rejected },
	};
}

const PAYLOAD_EXAMPLE = '{"findings":[{"id":"F1","verdict":"accepted","note":"…"}]}';

/**
 * Validate a triage payload against the reviewed findings: every finding id exactly once, a
 * verdict of `accepted`/`rejected`, and a trimmed note of 1..600 chars. Every problem is reported
 * in one {@link ToolError}. Items come back in finding order.
 */
export function parsePlanTriagePayload(
	payload: string,
	findings: readonly PlanReviewFinding[],
): PlanReviewTriageItem[] {
	let parsed: unknown;
	try {
		parsed = JSON.parse(payload);
	} catch (error) {
		throw new ToolError(
			`Triage payload is not valid JSON (${error instanceof Error ? error.message : String(error)}). Write ${PAYLOAD_EXAMPLE} to ${PLAN_TRIAGE_DEVICE_PATH}.`,
		);
	}
	if (!isRecord(parsed) || !Array.isArray(parsed.findings)) {
		throw new ToolError(`Triage payload must be an object with a "findings" array: ${PAYLOAD_EXAMPLE}`);
	}

	const expected = new Set(findings.map(finding => finding.id));
	const seen = new Set<string>();
	const byId = new Map<string, PlanReviewTriageItem>();
	const problems: string[] = [];
	const unknown: string[] = [];
	const duplicates: string[] = [];
	parsed.findings.forEach((entry: unknown, index: number) => {
		if (!isRecord(entry)) {
			problems.push(`findings[${index}] is not an object`);
			return;
		}
		const id = typeof entry.id === "string" ? entry.id.trim() : "";
		if (!id) {
			problems.push(`findings[${index}] has no "id"`);
			return;
		}
		if (!expected.has(id)) {
			unknown.push(id);
			return;
		}
		if (seen.has(id)) {
			duplicates.push(id);
			return;
		}
		seen.add(id);
		const verdict = entry.verdict;
		const verdictValid = verdict === "accepted" || verdict === "rejected";
		if (!verdictValid) problems.push(`${id}: "verdict" must be "accepted" or "rejected"`);
		const note = typeof entry.note === "string" ? entry.note.trim() : "";
		if (!note) problems.push(`${id}: "note" is empty`);
		else if (note.length > PLAN_TRIAGE_NOTE_MAX_CHARS) {
			problems.push(`${id}: "note" is ${note.length} chars (max ${PLAN_TRIAGE_NOTE_MAX_CHARS})`);
		}
		if (verdictValid) byId.set(id, { id, verdict, note });
	});

	const missing = findings.map(finding => finding.id).filter(id => !seen.has(id));
	if (missing.length > 0) problems.unshift(`missing ${missing.join(", ")}`);
	if (unknown.length > 0) problems.unshift(`unknown ${[...new Set(unknown)].join(", ")}`);
	if (duplicates.length > 0) problems.unshift(`duplicate ${[...new Set(duplicates)].join(", ")}`);
	if (problems.length > 0) {
		throw new ToolError(
			`Triage not recorded: ${problems.join("; ")}. Expected exactly one entry for each of ${findings
				.map(finding => finding.id)
				.join(", ")}.`,
		);
	}
	return findings.map(finding => byId.get(finding.id)!);
}
