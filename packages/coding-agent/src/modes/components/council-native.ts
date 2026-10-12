/**
 * Shared Tern Surface Protocol (TSP) vocabulary for council views. The live dock pane, the
 * transcript cards, the `convene` tool card and the plan-review header all draw run states, member
 * statuses, effort dots and spend through these helpers, so one council looks the same everywhere.
 */
import { node } from "@oh-my-pi/pi-tui/native/describe";
import type { NativeNode } from "@oh-my-pi/pi-tui/native/node";
import { formatCostCapped } from "@oh-my-pi/pi-tui/overlays/agent-hub-renderer.fork";
import { ADVISOR_MARKER } from "@oh-my-pi/pi-tui/render/render-utils.fork";
import { formatNumber } from "@oh-my-pi/pi-utils";
import type { TspAgentProps, TspCardStatus, TspTone } from "@oh-my-pi/pi-wire";
import { type CouncilRunState, councilStateBadgeLabel } from "../../council/state";

/** Role prefix of every native council node (`omp.council`, `omp.council.pane`, …). */
export const COUNCIL_NATIVE_ROLE = "omp.council";

/** A badge as `agent`/`tool` props carry it. */
export interface CouncilNativeBadge {
	text: string;
	tone?: TspTone;
	title?: string;
}

/** Spend in any council ledger shape (`CouncilUsage`, pane usage, consult usage). */
export interface CouncilUsageLike {
	requests?: number;
	tokens?: number;
	cost?: number;
}

/** Same palette as the ANSI pane and stats header: active states are accent. */
export function councilStateTone(state: CouncilRunState): TspTone {
	switch (state) {
		case "failed":
		case "interrupted":
			return "error";
		case "cancelling":
		case "completed-degraded":
			return "warning";
		case "completed":
			return "success";
		case "dispatching":
		case "planning":
		case "reviewing":
		case "awaiting-main":
		case "adjudicating":
		case "round-transition":
		case "publishing":
			return "accent";
	}
}

/** A run state as a card's status motion. */
export function councilCardStatus(state: CouncilRunState): TspCardStatus {
	switch (state) {
		case "completed":
		case "completed-degraded":
			return "done";
		case "failed":
			return "error";
		case "interrupted":
			return "cancelled";
		case "dispatching":
		case "planning":
		case "reviewing":
		case "awaiting-main":
		case "adjudicating":
		case "round-transition":
		case "publishing":
		case "cancelling":
			return "running";
	}
}

/** The run state as a toned badge (`Reviewing`, `Completed Degraded`, …). */
export function councilStateBadge(state: CouncilRunState): NativeNode {
	return node("badge", { text: councilStateBadgeLabel(state), tone: councilStateTone(state) });
}

/**
 * Any council status word as an `agent` node status: pane rows (`queued`, `waiting`, `retry`,
 * `succeeded`, `interrupted`), durable members and role stats (`pending`, `succeeded`, `cancelled`),
 * and live child progress (`completed`, `aborted`). `waiting` — blocked on the user's turn — is idle.
 */
export function councilAgentStatus(status: string): TspAgentProps["status"] {
	switch (status) {
		case "running":
		case "retry":
			return "running";
		case "succeeded":
		case "completed":
		case "done":
			return "done";
		case "failed":
			return "failed";
		case "interrupted":
		case "cancelled":
		case "aborted":
			return "aborted";
		case "waiting":
			return "idle";
		default:
			return "pending";
	}
}

/** Theme token for an effort level's model-chip dot; unknown or default effort has none. */
export function councilEffortToken(effort: string | null | undefined): string | undefined {
	switch (effort) {
		case "minimal":
			return "thinkingMinimal";
		case "low":
			return "thinkingLow";
		case "medium":
			return "thinkingMedium";
		case "high":
			return "thinkingHigh";
		case "xhigh":
		case "max":
			return "thinkingXhigh";
		default:
			return undefined;
	}
}

function positive(value: number | undefined): number | undefined {
	return value !== undefined && Number.isFinite(value) && value > 0 ? value : undefined;
}

/** Spend as `agent` node stats; zero buckets are omitted so an unstarted member shows none. */
export function councilUsageStats(usage: CouncilUsageLike | undefined): {
	requests?: number;
	tokens?: number;
	cost?: number;
} {
	return { requests: positive(usage?.requests), tokens: positive(usage?.tokens), cost: positive(usage?.cost) };
}

/** Spend as one line (`12 req · 48.2K tok · $0.42`); undefined when every bucket is empty. */
export function councilUsageText(usage: CouncilUsageLike | undefined): string | undefined {
	const parts: string[] = [];
	const requests = positive(usage?.requests);
	const tokens = positive(usage?.tokens);
	const cost = positive(usage?.cost);
	if (requests !== undefined) parts.push(`${formatNumber(requests)} req`);
	if (tokens !== undefined) parts.push(`${formatNumber(tokens)} tok`);
	if (cost !== undefined) parts.push(formatCostCapped(cost, 2));
	return parts.length > 0 ? parts.join(" · ") : undefined;
}

/** Advisor marker and served rounds as head badges; undefined when neither applies. */
export function councilRoleBadges(role: {
	advisor?: boolean;
	rounds?: readonly number[];
}): CouncilNativeBadge[] | undefined {
	const badges: CouncilNativeBadge[] = [];
	if (role.advisor)
		badges.push({ text: ADVISOR_MARKER, tone: "accent", title: "An advisor watches this agent's turns" });
	if (role.rounds && role.rounds.length > 0) {
		badges.push({ text: `R${role.rounds.join(",")}`, title: "Review rounds this reviewer serves" });
	}
	return badges.length > 0 ? badges : undefined;
}
