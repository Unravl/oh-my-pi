/**
 * Plan Reviewer: an independent read-only subagent that reviews a proposed plan before the
 * operator approves it. Owns the review lifecycle for the interactive mode — spawn, cancel,
 * record, deliver findings to the main agent, re-open the plan overlay — plus the overlay header
 * projection. Triage (`xd://triage`) is recorded statelessly by `./triage`.
 */
import { logger, prompt } from "@oh-my-pi/pi-utils";
import { PLAN_REVIEWER_ROLE } from "../config/model-roles.fork";
import type { InteractiveModeContext } from "../modes/types";
import { readPlanFile } from "../plan-mode/plan-files";
import assignmentTemplate from "../prompts/plan-review/assignment.md" with { type: "text" };
import findingsTemplate from "../prompts/plan-review/findings.md" with { type: "text" };
import { withSessionSpawnPermit } from "../task/index.fork";
import {
	reserveStructuredSubagentId,
	runStructuredSubagent,
	type StructuredSubagentResult,
} from "../task/structured-subagent";
import type { ToolSession } from "../tools";
import { PROPOSE_DEVICE_PATH } from "../tools/resolve";
import { PLAN_REVIEW_FINDINGS_MESSAGE_TYPE, type PlanReviewFindingsDetails } from "./card";
import { planReviewInline, renderPlanReviewHeader, renderPlanReviewStaleRow } from "./header";
import { normalizePlanReviewReport, PLAN_REVIEW_REPORT_SCHEMA, type PlanReviewReport } from "./schema";
import { cfgPlanAutoReview } from "./settings";
import {
	appendPlanReviewRecord,
	loadPlanReviewRecordsFor,
	type PlanReviewRecord,
	planContentHash,
	planReviewKey,
} from "./store";
import { PLAN_TRIAGE_DEVICE_PATH, proposeSlug } from "./triage";

export interface PlanReviewTarget {
	planFilePath: string;
	title: string;
	/** Content already in hand (overlay edits / just-read plan); read from disk when absent. */
	planContent?: string;
}

export type PlanReviewTrigger = "manual" | "auto";

const REVIEWER_LABEL = "PlanReviewer";
const REVIEWER_AGENT = "plan-reviewer";
const REVIEWER_TOOLS = ["read", "grep", "glob", "ast_grep"] as const;
const FALLBACK_SELECTOR = "@slow";
const OPERATOR_REQUEST_LIMIT = 3;
const OPERATOR_REQUEST_MAX_CHARS = 4000;
const ERROR_MAX_CHARS = 500;

interface PreparedReview {
	planFilePath: string;
	title: string;
	trigger: PlanReviewTrigger;
	toolSession: ToolSession;
	selector: string;
	roleAssigned: boolean;
	assignment: string;
	generation: number;
	sessionId: string | undefined;
	/** Fingerprint of the plan text the reviewer is given. */
	planHash: string;
}

type ReviewOutcome =
	| { status: "completed"; report: PlanReviewReport; reviewerModel: string }
	| { status: "failed"; error: string; reviewerModel: string }
	| { status: "cancelled"; reviewerModel: string };

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/** One bounded display line for records, status messages, and the header. */
function boundedError(value: string): string {
	const inline = planReviewInline(value);
	return inline.length > ERROR_MAX_CHARS ? `${inline.slice(0, ERROR_MAX_CHARS - 1)}…` : inline;
}

export class PlanReviewController {
	readonly #ctx: InteractiveModeContext;
	/** Bumped by {@link reset}; a review settling under an older generation is dropped silently. */
	#generation = 0;
	/** Abort handle of the running review; undefined when idle. */
	#running: AbortController | undefined;
	/** Plan keys whose auto-review is still preparing (before {@link #running} is set). */
	readonly #preparing = new Set<string>();

	constructor(ctx: InteractiveModeContext) {
		this.#ctx = ctx;
	}

	isRunning(): boolean {
		return this.#running !== undefined;
	}

	/** Esc: abort the running reviewer. Completion path records "cancelled" and re-opens the overlay. No-op when idle. */
	cancel(): void {
		this.#running?.abort();
	}

	/** Auto-review gate called by handlePlanApproval before the overlay. true = review started, caller returns without showing the overlay. */
	async maybeAutoReview(target: PlanReviewTarget, options?: { header?: readonly string[] }): Promise<boolean> {
		let preparingKey: string | undefined;
		try {
			if (options?.header) return false;
			if (!cfgPlanAutoReview.get(this.#ctx.settings)) return false;
			if (this.#running) return false;
			const cwd = this.#ctx.sessionManager.getCwd();
			const key = planReviewKey(target.planFilePath, cwd);
			if (this.#preparing.has(key)) return false;
			if (loadPlanReviewRecordsFor(this.#ctx.sessionManager, target.planFilePath, cwd).length > 0) return false;
			this.#preparing.add(key);
			preparingKey = key;
			const prepared = await this.#prepare(target, "auto");
			if (!prepared || this.#isStale(prepared) || this.#running) return false;
			void this.#run(prepared);
			return true;
		} catch (error) {
			logger.warn("Plan review: auto-review failed to start", { error: errorText(error) });
			this.#ctx.showError(`Plan review could not start: ${boundedError(errorText(error))}`);
			return false;
		} finally {
			if (preparingKey !== undefined) this.#preparing.delete(preparingKey);
		}
	}

	/** Manual start (the `Validate plan` choice / `v`). Never throws. */
	async start(target: PlanReviewTarget, trigger: PlanReviewTrigger): Promise<void> {
		const generation = this.#generation;
		try {
			if (this.#running) {
				this.#ctx.showWarning("The Plan Reviewer is already running — Esc cancels it.");
				return;
			}
			const prepared = await this.#prepare(target, trigger);
			if (!prepared) {
				// The caller already closed the overlay; put it back unless a reset made it moot.
				if (generation === this.#generation) this.#reopen(target);
				return;
			}
			// A reset during an awaited plan read must not be followed by a spawn it never aborted.
			if (this.#isStale(prepared)) return;
			if (this.#running) {
				this.#ctx.showWarning("The Plan Reviewer is already running — Esc cancels it.");
				return;
			}
			await this.#run(prepared);
		} catch (error) {
			logger.warn("Plan review: start failed", { error: errorText(error) });
			this.#ctx.showError(`Plan review could not start: ${boundedError(errorText(error))}`);
			if (generation === this.#generation) this.#reopen(target);
		}
	}

	/** Whether {@link reset} ran or the session changed since `prepared` was resolved. */
	#isStale(prepared: PreparedReview): boolean {
		return (
			prepared.generation !== this.#generation ||
			prepared.sessionId !== (this.#ctx.sessionManager.getSessionId() ?? undefined)
		);
	}

	/**
	 * Overlay header rows for this plan's reviews in the current plan-mode epoch; undefined when none.
	 * The last completed review stays on screen; under its headline (row 0, the collapsed form) go a
	 * later failed/cancelled attempt's status and, given `planContent`, a note when the plan changed
	 * after that review (after its triage, when one was recorded).
	 */
	headerFor(planFilePath: string, planContent?: string): readonly string[] | undefined {
		try {
			const records = loadPlanReviewRecordsFor(
				this.#ctx.sessionManager,
				planFilePath,
				this.#ctx.sessionManager.getCwd(),
			);
			const latest = records.at(-1);
			if (!latest) return undefined;
			const width = Math.max(40, this.#ctx.ui.terminal.columns || 80) - 4;
			const shown = records.findLast(record => record.status === "completed") ?? latest;
			const [headline, ...details] = renderPlanReviewHeader(shown, width);
			if (headline === undefined) return undefined;
			const notes = latest === shown ? [] : renderPlanReviewHeader(latest, width);
			const reviewedHash = shown.triage?.planHash ?? shown.planHash;
			if (
				shown.status === "completed" &&
				planContent !== undefined &&
				reviewedHash !== undefined &&
				planContentHash(planContent) !== reviewedHash
			) {
				notes.push(renderPlanReviewStaleRow(width));
			}
			return [headline, ...notes, ...details];
		} catch (error) {
			logger.warn("Plan review: header projection failed", { error: errorText(error) });
			return undefined;
		}
	}

	/** Abort any running review WITHOUT re-opening the overlay and drop in-memory state (session switch, /new, shutdown). */
	reset(): void {
		this.#generation++;
		const running = this.#running;
		this.#running = undefined;
		this.#preparing.clear();
		running?.abort();
	}

	/**
	 * Resolve everything a review needs. Shows a warning/error and returns undefined when anything
	 * is missing; returns undefined silently when {@link reset} ran meanwhile.
	 */
	async #prepare(target: PlanReviewTarget, trigger: PlanReviewTrigger): Promise<PreparedReview | undefined> {
		const ctx = this.#ctx;
		const generation = this.#generation;
		const sessionManager = ctx.sessionManager;
		const sessionId = sessionManager.getSessionId() ?? undefined;
		if (!ctx.planModeEnabled) {
			ctx.showWarning("Plan mode is not active.");
			return undefined;
		}

		let toolSession: ToolSession;
		try {
			toolSession = ctx.session.getToolSession();
		} catch (error) {
			logger.warn("Plan review: ToolSession unavailable", { error: errorText(error) });
			ctx.showError(`Plan review is unavailable: ${boundedError(errorText(error))}`);
			return undefined;
		}

		const cwd = sessionManager.getCwd();
		let planContent = target.planContent;
		if (planContent === undefined) {
			try {
				planContent =
					(await readPlanFile(target.planFilePath, {
						localProtocolOptions: {
							getArtifactsDir: () => sessionManager.getArtifactsDir(),
							getSessionId: () => sessionManager.getSessionId(),
						},
						cwd,
					})) ?? undefined;
			} catch (error) {
				logger.warn("Plan review: plan read failed", { error: errorText(error) });
				if (generation !== this.#generation) return undefined;
				ctx.showError(`Plan review could not read ${target.planFilePath}: ${boundedError(errorText(error))}`);
				return undefined;
			}
			if (generation !== this.#generation) return undefined;
		}
		if (!planContent?.trim()) {
			ctx.showError(`Plan file not found at ${target.planFilePath}`);
			return undefined;
		}

		const assigned = ctx.settings.getModelRole(PLAN_REVIEWER_ROLE)?.trim();
		const selector = assigned || FALLBACK_SELECTOR;

		const records = loadPlanReviewRecordsFor(sessionManager, target.planFilePath, cwd);
		const completed = records.filter(record => record.status === "completed");
		const lastTriaged = completed.findLast(record => record.triage !== undefined);
		const previousTriage = (lastTriaged?.triage?.items ?? []).map(item => ({
			id: item.id,
			title: lastTriaged?.report?.findings.find(finding => finding.id === item.id)?.title ?? "",
			verdict: item.verdict,
			note: item.note,
		}));
		const assignment = prompt.render(assignmentTemplate, {
			cwd,
			title: target.title,
			planFilePath: target.planFilePath,
			round: completed.length + 1,
			operatorRequests: this.#operatorRequests(),
			previousTriage,
			planContent,
		});

		return {
			planFilePath: target.planFilePath,
			title: target.title,
			trigger,
			toolSession,
			selector,
			roleAssigned: Boolean(assigned),
			assignment,
			generation,
			sessionId,
			planHash: planContentHash(planContent),
		};
	}

	/** Up to three most recent operator-authored user messages on the current branch, oldest first. */
	#operatorRequests(): string[] {
		const requests: string[] = [];
		const branch = this.#ctx.sessionManager.getBranch();
		for (let index = branch.length - 1; index >= 0 && requests.length < OPERATOR_REQUEST_LIMIT; index--) {
			const entry = branch[index];
			if (entry.type !== "message" || entry.message.role !== "user") continue;
			const message = entry.message;
			if (message.synthetic || message.attribution === "agent") continue;
			const text = (
				typeof message.content === "string"
					? message.content
					: message.content
							.filter(part => part.type === "text")
							.map(part => part.text)
							.join("\n")
			).trim();
			if (!text) continue;
			requests.push(
				text.length > OPERATOR_REQUEST_MAX_CHARS ? `${text.slice(0, OPERATOR_REQUEST_MAX_CHARS - 1)}…` : text,
			);
		}
		return requests.reverse();
	}

	/** Spawn the reviewer, then record and act on the outcome. Never throws. */
	async #run(prepared: PreparedReview): Promise<void> {
		const ctx = this.#ctx;
		const abort = new AbortController();
		this.#running = abort;
		const reviewId = crypto.randomUUID();
		const startedAt = Date.now();
		let agentId: string | undefined;
		let outcome: ReviewOutcome;
		try {
			ctx.showStatus(
				`Plan Reviewer (${prepared.selector}) is reviewing ${prepared.title} — Esc cancels${
					prepared.roleAssigned ? "" : " · assign a Plan Reviewer in /model → Roles"
				}`,
			);
			agentId = await reserveStructuredSubagentId(prepared.toolSession, {
				label: REVIEWER_LABEL,
				inspectOnly: true,
			});
			const id = agentId;
			const result = await withSessionSpawnPermit(prepared.toolSession, abort.signal, () =>
				runStructuredSubagent({
					session: prepared.toolSession,
					invocationKind: "task",
					assignment: prepared.assignment,
					agent: REVIEWER_AGENT,
					model: prepared.selector,
					pinModel: prepared.roleAssigned,
					tools: REVIEWER_TOOLS,
					spawns: ["scout"],
					restrictToolNames: true,
					inheritContextFiles: true,
					autoloadSkills: [],
					outputSchema: PLAN_REVIEW_REPORT_SCHEMA,
					schemaMode: "strict",
					enableIrc: false,
					identity: { id, label: REVIEWER_LABEL, inspectOnly: true },
					signal: abort.signal,
				}),
			);
			outcome = this.#classify(result, prepared.selector, abort.signal);
		} catch (error) {
			outcome = abort.signal.aborted
				? { status: "cancelled", reviewerModel: prepared.selector }
				: { status: "failed", error: boundedError(errorText(error)), reviewerModel: prepared.selector };
			if (!abort.signal.aborted) logger.warn("Plan review: reviewer failed", { error: errorText(error) });
		} finally {
			if (this.#running === abort) this.#running = undefined;
		}

		// A reset (session switch, /new, shutdown) or a different session owns the screen now.
		if (this.#isStale(prepared)) {
			logger.debug("Plan review: dropping result for a stale session", { reviewId });
			return;
		}

		const record: PlanReviewRecord = {
			version: 1,
			reviewId,
			planFilePath: prepared.planFilePath,
			title: prepared.title,
			trigger: prepared.trigger,
			status: outcome.status,
			startedAt,
			finishedAt: Date.now(),
			reviewerModel: outcome.reviewerModel,
			roleAssigned: prepared.roleAssigned,
			planHash: prepared.planHash,
			...(agentId ? { agentId } : {}),
			...(outcome.status === "completed" ? { report: outcome.report } : {}),
			...(outcome.status === "failed" ? { error: outcome.error } : {}),
		};
		try {
			appendPlanReviewRecord(ctx.sessionManager, record);
		} catch (error) {
			logger.warn("Plan review: failed to persist the review record", { error: errorText(error) });
			ctx.showWarning(`Plan review result could not be saved: ${boundedError(errorText(error))}`);
		}

		const target = { planFilePath: prepared.planFilePath, title: prepared.title };
		try {
			if (outcome.status === "cancelled") {
				ctx.showStatus("Plan review cancelled.");
				this.#reopen(target);
			} else if (outcome.status === "failed") {
				ctx.showError(`Plan review failed: ${outcome.error}`);
				this.#reopen(target);
			} else if (outcome.report.findings.length === 0) {
				ctx.showStatus("Plan Reviewer found no issues.");
				this.#reopen(target);
			} else {
				await this.#deliverFindings(record, outcome.report);
			}
		} catch (error) {
			logger.warn("Plan review: completion handling failed", { error: errorText(error) });
			ctx.showError(`Plan review could not be delivered: ${boundedError(errorText(error))}`);
			this.#reopen(target);
		}
	}

	#classify(result: StructuredSubagentResult, selector: string, signal: AbortSignal): ReviewOutcome {
		const child = result.result;
		const reviewerModel = child.resolvedModel ?? selector;
		if (signal.aborted) return { status: "cancelled", reviewerModel };
		if (child.aborted) {
			return {
				status: "failed",
				error: boundedError(child.abortReason ?? "the Plan Reviewer was aborted"),
				reviewerModel,
			};
		}
		if (child.exitCode !== 0 || child.error) {
			return {
				status: "failed",
				error: boundedError(
					child.error ?? (child.stderr || `the Plan Reviewer exited with code ${child.exitCode}`),
				),
				reviewerModel,
			};
		}
		if (child.structuredOutput?.status !== "valid") {
			return {
				status: "failed",
				error: boundedError(child.structuredOutput?.error ?? "the Plan Reviewer returned no valid report"),
				reviewerModel,
			};
		}
		try {
			return { status: "completed", report: normalizePlanReviewReport(child.structuredOutput.data), reviewerModel };
		} catch (error) {
			return { status: "failed", error: boundedError(errorText(error)), reviewerModel };
		}
	}

	/** Hand a report with findings to the main agent as a displayed custom message that starts (or queues) a turn. */
	async #deliverFindings(record: PlanReviewRecord, report: PlanReviewReport): Promise<void> {
		const ctx = this.#ctx;
		const count = report.findings.length;
		if (!ctx.planModeEnabled) {
			ctx.showWarning(
				`Plan Reviewer reported ${count} finding${count === 1 ? "" : "s"}, but plan mode is no longer active; they were not sent to the agent.`,
			);
			return;
		}
		const details: PlanReviewFindingsDetails = {
			reviewId: record.reviewId,
			planFilePath: record.planFilePath,
			title: record.title,
			reviewerModel: record.reviewerModel,
			...(record.agentId ? { agentId: record.agentId } : {}),
			report,
		};
		const content = prompt.render(findingsTemplate, {
			planFilePath: record.planFilePath,
			title: record.title,
			reviewerModel: record.reviewerModel,
			verdict: report.verdict,
			summary: report.summary,
			findingCount: count,
			findings: report.findings,
			strengths: report.strengths,
			triageDevice: PLAN_TRIAGE_DEVICE_PATH,
			findingIds: report.findings.map(finding => finding.id).join(", "),
			proposeSlug: proposeSlug(record.planFilePath, record.title),
			proposeDevice: PROPOSE_DEVICE_PATH,
		});
		// `followUp` only applies when the agent is busy; idle, this starts the turn directly.
		const dispatched = await ctx.session.promptCustomMessage(
			{ customType: PLAN_REVIEW_FINDINGS_MESSAGE_TYPE, content, display: true, details, attribution: "agent" },
			{ streamingBehavior: "followUp" },
		);
		if (!dispatched) {
			ctx.showWarning("Plan review findings were not delivered to the agent; press v on the plan to run it again.");
			this.#reopen({ planFilePath: record.planFilePath, title: record.title });
		}
	}

	/** Re-present the plan overlay when nothing else owns the screen. */
	#reopen(target: { planFilePath: string; title: string }): void {
		const ctx = this.#ctx;
		if (!ctx.planModeEnabled || ctx.session.isStreaming) return;
		void ctx
			.handlePlanApproval({ planFilePath: target.planFilePath, title: target.title, planExists: true })
			.catch((error: unknown) => {
				logger.warn("Plan review: re-opening the plan overlay failed", { error: errorText(error) });
			});
	}
}
