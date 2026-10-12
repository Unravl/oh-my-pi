/**
 * Structured progress for the `convene` tool's `details`: one row per council child (consult
 * reviewers; a plan run's current-round reviewers plus its delegated adjudicator). The tool's text
 * content stays the model's; these rows exist only so a native surface can draw live `agent` nodes.
 */
import type { AgentProgress } from "@oh-my-pi/pi-tui/tools/task";
import type { CouncilConsultReply } from "../council/consult";
import { councilRoleLabel } from "../config/model-roles.fork";
import type {
	CouncilCoordinatorSnapshot,
	CouncilKickoffPreview,
	CouncilMemberLiveProgress,
} from "../council/coordinator";
import { COUNCIL_ADJUDICATOR_PROGRESS_ORDER, COUNCIL_PLANNER_PROGRESS_ROUND } from "../council/events";
import type { CouncilConsultPlan } from "../council/preflight";
import type { CouncilManifest, CouncilMemberStatus, CouncilRoundRecord } from "../council/state";
import { adjudicatorRowStatus, councilCurrentRound } from "../council/stats";

/**
 * One council child as the convene card draws it. `status` uses the pane vocabulary (`queued`,
 * `running`, `retry`, `succeeded`, `failed`, `interrupted`), which `councilAgentStatus` maps.
 */
export interface ConveneMemberDetails {
	/** Stable sibling key: `r<index>` for a consult reviewer, `member:<role>` / `adjudicator` for a plan. */
	key: string;
	label: string;
	kind: "reviewer" | "adjudicator";
	model?: string;
	effort?: string | null;
	advisor?: boolean;
	status: string;
	attempts?: number;
	/** Reserved child id; `history://<agentId>` reaches its transcript. */
	agentId?: string;
	tool?: string;
	toolArgs?: string;
	toolIntent?: string;
	toolStartedAtMs?: number;
	intent?: string;
	retry?: { attempt: number; max: number; startedAtMs: number; delayMs: number; error?: string };
	requests?: number;
	tokens?: number;
	cost?: number;
	/** Wall-clock start, so a describe can hand the terminal an age. */
	startedAtMs?: number;
	/** Settled duration. */
	durationMs?: number;
	error?: string;
}

/** Live child status in the pane vocabulary. */
function liveStatus(status: AgentProgress["status"], retrying: boolean): string {
	if (retrying) return "retry";
	switch (status) {
		case "pending":
			return "queued";
		case "completed":
			return "succeeded";
		case "aborted":
			return "interrupted";
		default:
			return status;
	}
}

function durableStatus(status: CouncilMemberStatus, attempts: number): string {
	switch (status) {
		case "pending":
			return "queued";
		case "running":
			return attempts > 1 ? "retry" : "running";
		case "cancelled":
			return "interrupted";
		default:
			return status;
	}
}

function retryOf(state: AgentProgress["retryState"]): ConveneMemberDetails["retry"] {
	if (!state) return undefined;
	return {
		attempt: state.attempt,
		max: state.maxAttempts,
		startedAtMs: state.startedAtMs,
		delayMs: state.delayMs,
		error: state.errorMessage,
	};
}

/** Queued consult rows, one per roster reviewer, in roster order. */
export function consultMembers(plan: CouncilConsultPlan): ConveneMemberDetails[] {
	return plan.members.map((member, index) => ({
		key: `r${index}`,
		label: councilRoleLabel(member.role),
		kind: "reviewer",
		model: `${member.model.provider}/${member.model.id}`,
		effort: member.effort ?? null,
		advisor: member.advisor,
		status: "queued",
	}));
}

/** Fold one reviewer progress sample into its consult row; returns the new row. */
export function applyConsultProgress(
	row: ConveneMemberDetails,
	progress: AgentProgress,
	nowMs: number,
): ConveneMemberDetails {
	const running = progress.status === "running";
	return {
		...row,
		agentId: progress.id || row.agentId,
		status: liveStatus(progress.status, progress.retryState !== undefined),
		tool: running ? progress.currentTool : undefined,
		toolArgs: running ? progress.currentToolArgs : undefined,
		toolIntent: running ? progress.currentToolIntent : undefined,
		toolStartedAtMs: running ? progress.currentToolStartMs : undefined,
		intent: progress.lastIntent,
		retry: retryOf(progress.retryState),
		requests: progress.requests,
		tokens: progress.tokens,
		cost: progress.cost,
		startedAtMs: nowMs - progress.durationMs,
		durationMs: running ? undefined : progress.durationMs,
	};
}

/** Settled consult rows: each reply's outcome and charge over its last live sample. */
export function settleConsultMembers(
	rows: readonly ConveneMemberDetails[],
	replies: readonly CouncilConsultReply[],
	nowMs: number,
): ConveneMemberDetails[] {
	return replies.map((reply, index) => {
		const row = rows[index];
		return {
			key: row?.key ?? `r${index}`,
			label: reply.label,
			kind: "reviewer",
			model: reply.model,
			effort: row?.effort,
			advisor: row?.advisor,
			status: reply.answer !== undefined ? "succeeded" : "failed",
			agentId: reply.agentId,
			requests: reply.usage.requests,
			tokens: reply.usage.tokens,
			cost: reply.usage.cost,
			startedAtMs: row?.startedAtMs,
			durationMs:
				row?.durationMs ?? (row?.startedAtMs !== undefined ? Math.max(0, nowMs - row.startedAtMs) : undefined),
			error: reply.failure?.slice(0, 500),
		};
	});
}

/** Queued plan rows from the pre-spend kickoff: round-1 reviewers, then a delegated adjudicator. */
export function kickoffMembers(preview: CouncilKickoffPreview): ConveneMemberDetails[] {
	const rows: ConveneMemberDetails[] = preview.members
		.filter(member => member.rounds.includes(1))
		.map(member => ({
			key: `member:${member.role}`,
			label: councilRoleLabel(member.role),
			kind: "reviewer",
			model: member.model,
			advisor: member.advisorModel !== undefined,
			status: "queued",
		}));
	if (preview.adjudicator.mode === "delegated") {
		rows.push({
			key: "adjudicator",
			label: "Adjudicator",
			kind: "adjudicator",
			model: preview.adjudicator.model,
			advisor: preview.adjudicator.advisorModel !== undefined,
			status: "queued",
		});
	}
	return rows;
}

/** The round a plan card watches: running, else the first without a plan version, else the newest. */
export function conveneWatchedRound(manifest: CouncilManifest): CouncilRoundRecord | undefined {
	return (
		manifest.rounds.find(round => round.status === "running") ??
		manifest.rounds.find(round => !manifest.planVersions.some(version => version.round === round.round)) ??
		councilCurrentRound(manifest)
	);
}

function liveRow(row: ConveneMemberDetails, live: CouncilMemberLiveProgress | undefined): ConveneMemberDetails {
	if (!live) return row;
	const running = live.status === "running";
	return {
		...row,
		agentId: live.agentId,
		status: liveStatus(live.status, live.retryState !== undefined),
		attempts: Math.max(row.attempts ?? 0, live.attempt),
		tool: running ? live.currentTool : undefined,
		toolArgs: running ? live.currentToolArgs : undefined,
		intent: live.lastIntent,
		retry: retryOf(live.retryState),
		requests: live.requests,
		tokens: live.tokens,
		cost: live.cost,
	};
}

function isoMs(iso: string | null | undefined): number | undefined {
	if (!iso) return undefined;
	const ms = Date.parse(iso);
	return Number.isFinite(ms) ? ms : undefined;
}

/** Plan rows from a coordinator snapshot: the watched round's reviewers, then a delegated adjudicator. */
export function snapshotMembers(snapshot: CouncilCoordinatorSnapshot): ConveneMemberDetails[] {
	const manifest = snapshot.manifest;
	const round = conveneWatchedRound(manifest);
	const roundNumber = round?.round ?? 1;
	const rows: ConveneMemberDetails[] = [];
	for (const rosterMember of [...manifest.roster].sort((left, right) => left.order - right.order)) {
		if (!rosterMember.enabled || !rosterMember.rounds.includes(roundNumber)) continue;
		const record = round?.members.find(member => member.order === rosterMember.order);
		const live = snapshot.members.find(
			progress => progress.round === roundNumber && progress.order === rosterMember.order,
		);
		const startedAtMs = isoMs(record?.startedAt);
		const finishedAtMs = isoMs(record?.finishedAt);
		const base: ConveneMemberDetails = {
			key: `member:${rosterMember.role}`,
			label: councilRoleLabel(rosterMember.role),
			kind: "reviewer",
			model: rosterMember.resolvedModel,
			effort: rosterMember.effort,
			advisor: rosterMember.advisor,
			status: record ? durableStatus(record.status, record.attempts) : "queued",
			attempts: record?.attempts,
			agentId: record?.agentIds?.at(-1),
			requests: record?.usage?.requests,
			tokens: record?.usage?.tokens,
			cost: record?.usage?.cost,
			startedAtMs,
			durationMs:
				startedAtMs !== undefined && finishedAtMs !== undefined
					? Math.max(0, finishedAtMs - startedAtMs)
					: undefined,
			error: record?.failureReason ?? undefined,
		};
		rows.push(liveRow(base, live));
	}
	if (manifest.adjudicator.mode === "delegated") {
		const live = snapshot.members.find(
			progress =>
				progress.round === COUNCIL_PLANNER_PROGRESS_ROUND && progress.order === COUNCIL_ADJUDICATOR_PROGRESS_ORDER,
		);
		const status = adjudicatorRowStatus(manifest);
		rows.push(
			liveRow(
				{
					key: "adjudicator",
					label: "Adjudicator",
					kind: "adjudicator",
					model: manifest.adjudicator.resolvedModel,
					effort: manifest.adjudicator.effort,
					advisor: manifest.adjudicator.advisor,
					status: status === "pending" ? "queued" : status,
					attempts: manifest.adjudicator.agentIds?.length,
					agentId: manifest.adjudicator.agentIds?.at(-1),
					requests: manifest.adjudicatorUsage?.requests,
					tokens: manifest.adjudicatorUsage?.tokens,
					cost: manifest.adjudicatorUsage?.cost,
				},
				live,
			),
		);
	}
	return rows;
}

/** What changes a plan card's shape (state, round, row statuses): emitted at once, not on the cadence. */
export function snapshotShape(snapshot: CouncilCoordinatorSnapshot, rows: readonly ConveneMemberDetails[]): string {
	const manifest = snapshot.manifest;
	return `${manifest.state}|${conveneWatchedRound(manifest)?.round ?? 0}|${rows
		.map(row => `${row.key}=${row.status}:${row.attempts ?? 0}`)
		.join(",")}`;
}
