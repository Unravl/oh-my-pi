/**
 * Native (TSP) view of the `convene` tool card: a `Council` head over live `agent` rows per council
 * child while the run is under way, then the settled consult answers or the adjudicated plan. The
 * ANSI card is unchanged — the tool has no `renderCall`/`renderResult`, so only native terminals see
 * this. Every string here came from a model or the user, so it is sanitized before it is drawn.
 */
import { sanitizeText } from "@oh-my-pi/pi-utils";
import { compact, kv, md, node, span, text } from "@oh-my-pi/pi-tui/native/describe";
import { OwnerMemo } from "@oh-my-pi/pi-tui/native/memo";
import type { NativeChild, NativeNode } from "@oh-my-pi/pi-tui/native/node";
import { plainText } from "@oh-my-pi/pi-tui/native/spans";
import { replaceTabs } from "@oh-my-pi/pi-tui/render/render-utils";
import { errorText, fileHref, noteText, resultText } from "@oh-my-pi/pi-tui/tools/native-view";
import type {
	NativeToolHead,
	NativeToolView,
	RenderResultContextOptions,
	RenderResultOptions,
	ToolRenderResult,
} from "@oh-my-pi/pi-tui/tools/renderer";
import type { TspAgentProps, TspTone } from "@oh-my-pi/pi-wire";
import { COUNCIL_RUN_STATES, type CouncilRunState, councilStateBadgeLabel } from "../council/state";
import {
	COUNCIL_NATIVE_ROLE,
	type CouncilNativeBadge,
	councilAgentStatus,
	councilEffortToken,
	councilRoleBadges,
	councilStateTone,
	councilUsageStats,
	councilUsageText,
} from "../modes/components/council-native";
import type { ConveneToolDetails, ConveneToolParams } from "./convene";
import type { ConveneMemberDetails } from "./convene-progress";

const TARGET_CHARS = 200;
const GIST_CHARS = 160;
const WARNING_ROWS = 5;
const PLAN_PREVIEW_LINES = 12;
/** Collapsed clamp that keeps the (collapsed, ~1-2 line) member rows of a consult/error card visible. */
const MEMBER_PREVIEW_LINES = 12;

type ConveneArgs = Partial<ConveneToolParams> | undefined;

/** Model/user text as one display line. */
function oneLine(value: string, limit: number): string {
	const line = replaceTabs(plainText(sanitizeText(value)))
		.replace(/\s+/g, " ")
		.trim();
	return line.length > limit ? `${line.slice(0, limit - 1)}…` : line;
}

/** Model/user text as a multi-line block. */
function block(value: string): string {
	return replaceTabs(plainText(sanitizeText(value))).trim();
}

function runState(state: string | undefined): CouncilRunState | undefined {
	return state !== undefined && (COUNCIL_RUN_STATES as readonly string[]).includes(state)
		? (state as CouncilRunState)
		: undefined;
}

/** The first prose line of an answer, without Markdown list/heading/emphasis lead-ins. */
function gist(answer: string): string | undefined {
	for (const raw of answer.split("\n")) {
		const line = raw.replace(/^\s*(?:#{1,6}\s+|[-*+]\s+|>\s*|\d+[.)]\s+)/, "").replace(/[*_`]/g, "");
		const trimmed = oneLine(line, GIST_CHARS);
		if (trimmed) return trimmed;
	}
	return undefined;
}

function head(args: ConveneArgs, details: ConveneToolDetails | undefined, isError: boolean): NativeToolHead {
	const action = details?.action ?? args?.action;
	const meta: string[] = [];
	if (action) meta.push(action);
	const reviewers =
		details?.reviewers ??
		(details?.members?.filter(member => member.kind === "reviewer").length || details?.launched);
	if (reviewers) meta.push(`${reviewers} reviewer${reviewers === 1 ? "" : "s"}`);
	if (action === "plan" && details?.round && details.totalRounds && details.totalRounds > 1) {
		meta.push(`round ${details.round}/${details.totalRounds}`);
	}
	const badges: CouncilNativeBadge[] = [];
	const state = runState(details?.state);
	if (state) badges.push({ text: councilStateBadgeLabel(state), tone: councilStateTone(state) });
	if (action === "consult" && details?.answered !== undefined && details.launched) {
		badges.push({
			text: `${details.answered}/${details.launched} answered`,
			tone: details.answered === details.launched ? "success" : "warning",
		});
	}
	let note: string | undefined;
	if (state === "interrupted" || state === "cancelling") note = "cancelled";
	else if (state === "completed-degraded") note = "partial";
	else if (
		!isError &&
		action === "consult" &&
		details?.answered !== undefined &&
		details.launched &&
		details.answered < details.launched
	) {
		note = "partial";
	}
	const target = typeof args?.task === "string" ? oneLine(args.task, TARGET_CHARS) : "";
	return {
		title: "Council",
		target: target || undefined,
		targetKind: target ? "query" : undefined,
		meta: meta.length > 0 ? meta : undefined,
		badges: badges.length > 0 ? badges : undefined,
		note,
	};
}

function memberBadges(member: ConveneMemberDetails): CouncilNativeBadge[] | undefined {
	const badges = [...(councilRoleBadges({ advisor: member.advisor }) ?? [])];
	if ((member.attempts ?? 0) > 1) badges.push({ text: `attempt ${member.attempts}`, tone: "warning" });
	return badges.length > 0 ? badges : undefined;
}

/** One council child as an `agent` node; `children` are its expanded content. */
function memberNode(
	member: ConveneMemberDetails,
	nowMs: number,
	expanded: boolean,
	children: readonly (NativeNode | undefined)[],
	task?: string,
): NativeNode {
	const status = councilAgentStatus(member.status);
	const running = status === "running";
	const intent = member.toolIntent ?? member.toolArgs;
	const tool: TspAgentProps["tool"] =
		running && member.tool
			? {
					name: oneLine(member.tool, 60),
					intent: intent ? oneLine(intent, GIST_CHARS) || undefined : undefined,
					age: member.toolStartedAtMs !== undefined ? Math.max(0, nowMs - member.toolStartedAtMs) : undefined,
				}
			: null;
	const retry: TspAgentProps["retry"] =
		running && member.retry
			? {
					attempt: member.retry.attempt,
					max: member.retry.max,
					age: Math.max(0, nowMs - member.retry.startedAtMs),
					delay: member.retry.delayMs,
					error: member.retry.error ? oneLine(member.retry.error, GIST_CHARS) : undefined,
				}
			: null;
	const timing = running
		? member.startedAtMs !== undefined
			? { age: Math.max(0, nowMs - member.startedAtMs) }
			: {}
		: member.durationMs !== undefined
			? { took: member.durationMs }
			: {};
	return node(
		"agent",
		{
			name: oneLine(member.label, 60),
			agent: member.kind,
			task,
			status,
			model: member.model ? oneLine(member.model, 120) : undefined,
			thinking: councilEffortToken(member.effort),
			tool,
			stats: { ...councilUsageStats(member), ...timing },
			retry,
			badges: memberBadges(member),
			collapsible: true,
			collapsed: !expanded,
		},
		compact([
			...children,
			member.agentId ? text([span(`history://${member.agentId}`, "dim mono")], { lines: 1 }) : undefined,
		]),
		member.key,
	);
}

/** A live row: what it is doing now, or why it failed. */
function liveMember(member: ConveneMemberDetails, nowMs: number, expanded: boolean): NativeNode {
	const running = councilAgentStatus(member.status) === "running";
	return memberNode(member, nowMs, expanded, [
		running && !member.tool && member.intent ? noteText(oneLine(member.intent, GIST_CHARS), "dim", 1) : undefined,
		member.error ? errorText(block(member.error)) : undefined,
	]);
}

function warningLines(warnings: readonly string[] | undefined): NativeNode | undefined {
	if (!warnings || warnings.length === 0) return undefined;
	const shown = warnings
		.slice(0, WARNING_ROWS)
		.map(warning => text([span(`! ${oneLine(warning, 400)}`, "warning")], { wrap: "word" }));
	if (warnings.length > WARNING_ROWS) shown.push(noteText(`+${warnings.length - WARNING_ROWS} more warnings`, "dim"));
	return node("col", { role: `${COUNCIL_NATIVE_ROLE}.warnings` }, shown, "warnings");
}

/**
 * Each reviewer's reply as it appears in the tool text: after its `Transcript: history://<id>` line,
 * up to the next reviewer's `## ` heading (or the trailing warnings / truncation notice). Keyed by
 * agent id, which is unique per reply.
 */
function consultReplies(
	output: string,
	members: readonly ConveneMemberDetails[],
	hasWarnings: boolean,
): Map<string, string> {
	const located: { agentId: string; marker: number; start: number }[] = [];
	for (const member of members) {
		if (!member.agentId) continue;
		const marker = `Transcript: history://${member.agentId}\n`;
		const at = output.indexOf(marker);
		if (at >= 0) located.push({ agentId: member.agentId, marker: at, start: at + marker.length });
	}
	located.sort((left, right) => left.marker - right.marker);
	let tail = output.length;
	const truncated = output.lastIndexOf("\n\n[truncated at ");
	if (truncated >= 0) tail = truncated;
	if (hasWarnings) {
		const warnings = output.lastIndexOf("\n\n## Warnings\n");
		if (warnings >= 0) tail = Math.min(tail, warnings);
	}
	const replies = new Map<string, string>();
	located.forEach((entry, index) => {
		const next = located[index + 1];
		const end = next ? output.lastIndexOf("\n\n## ", next.marker) : tail;
		if (end > entry.start) replies.set(entry.agentId, output.slice(entry.start, end).trim());
	});
	return replies;
}

function describeConsultResult(
	result: ToolRenderResult<ConveneToolDetails>,
	details: ConveneToolDetails,
	expanded: boolean,
	nowMs: number,
): NativeNode[] {
	const replies = consultReplies(resultText(result), details.members ?? [], (details.warnings?.length ?? 0) > 0);
	const agents = (details.members ?? []).map(member => {
		const reply = member.agentId ? replies.get(member.agentId) : undefined;
		const answered = councilAgentStatus(member.status) === "done";
		const failure = !answered ? (reply?.replace(/^Did not answer:\s*/, "") ?? member.error) : undefined;
		const answer = answered && reply ? block(reply) : undefined;
		return memberNode(
			member,
			nowMs,
			expanded,
			[
				answer ? md(answer, { role: `${COUNCIL_NATIVE_ROLE}.answer` }) : undefined,
				failure ? errorText(block(failure)) : undefined,
			],
			answer ? gist(answer) : failure ? oneLine(failure, GIST_CHARS) : undefined,
		);
	});
	const spend = councilUsageText(details.usage ?? { cost: details.cost });
	return compact([
		...agents,
		warningLines(details.warnings),
		spend ? text([span(spend, "muted")], { role: "omp.tool.stats" }) : undefined,
	]);
}

function describePlanResult(result: ToolRenderResult<ConveneToolDetails>, details: ConveneToolDetails): NativeNode[] {
	const state = runState(details.state);
	const output = resultText(result);
	const plan =
		details.planStart !== undefined && details.planStart > 0 && details.planStart < output.length
			? block(output.slice(details.planStart))
			: "";
	const href = details.planFile ? fileHref(details.planFile) : undefined;
	const spend = councilUsageText(details.usage ?? { cost: details.cost });
	return compact([
		kv([
			["State", state ? [span(councilStateBadgeLabel(state), councilStateTone(state))] : undefined],
			["Rounds", details.totalRounds !== undefined ? String(details.totalRounds) : undefined],
			[
				"Reviewers",
				details.launched !== undefined ? `${details.answered ?? 0}/${details.launched} succeeded` : undefined,
			],
			["Spend", spend],
			[
				"Plan",
				details.planUrl ? [span(oneLine(details.planUrl, 400), "path", href ? { href } : undefined)] : undefined,
			],
		]),
		noteText("Not submitted for plan review: this brief is the caller's to judge.", "muted"),
		warningLines(details.warnings),
		plan ? md(plan, { role: `${COUNCIL_NATIVE_ROLE}.plan` }) : undefined,
	]);
}

function describeConveneResult(
	result: ToolRenderResult<ConveneToolDetails>,
	options: RenderResultContextOptions,
	args: ConveneArgs,
): NativeToolView {
	const details = result.details;
	const isError = result.isError === true;
	const toolHead = head(args, details, isError);
	const nowMs = Date.now();
	if (isError) {
		return {
			tool: toolHead,
			tone: "error",
			preview: { lines: MEMBER_PREVIEW_LINES },
			body: compact<NativeChild>([
				errorText(resultText(result).trim() || "Council failed"),
				...(details?.members ?? []).map(member => liveMember(member, nowMs, options.expanded)),
			]),
		};
	}
	if (!details) return { tool: toolHead };
	if (options.isPartial) {
		return {
			tool: toolHead,
			// A consult has no dock pane, so its collapsed card must show the reviewer rows; a plan run's
			// live view is the council dock pane, which this card would only duplicate.
			preview: details.action === "consult" ? { lines: MEMBER_PREVIEW_LINES } : "none",
			body: (details.members ?? []).map(member => liveMember(member, nowMs, options.expanded)),
		};
	}
	if (details.action === "consult") {
		const tone: TspTone | undefined =
			details.answered !== undefined && details.launched && details.answered < details.launched
				? "warning"
				: undefined;
		return {
			tool: toolHead,
			tone,
			preview: { lines: MEMBER_PREVIEW_LINES },
			body: describeConsultResult(result, details, options.expanded, nowMs),
		};
	}
	const state = runState(details.state);
	return {
		tool: toolHead,
		tone: state === "completed-degraded" ? "warning" : undefined,
		preview: { lines: PLAN_PREVIEW_LINES },
		body: describePlanResult(result, details),
	};
}

const callMemo = new OwnerMemo<NativeToolView>();
const resultMemo = new OwnerMemo<NativeToolView>();

/** `describeCall` for the convene tool: the `Council` head while arguments stream. */
export function describeConveneToolCall(args: ConveneArgs, options: RenderResultOptions): NativeToolView {
	return callMemo.get(args, [args?.action, args?.task, options.argsComplete], () => ({
		tool: head(args, undefined, false),
	}));
}

/**
 * `describeResult` for the convene tool: live rows on partial updates, then settled answers or the
 * plan. Keyed on the details object (each update emits a fresh one) — the transcript hands a new
 * result wrapper every call, so the wrapper itself cannot own the memo.
 */
export function describeConveneToolResult(
	result: ToolRenderResult<ConveneToolDetails>,
	options: RenderResultContextOptions,
	args?: ConveneArgs,
): NativeToolView {
	const owner = (result.details ?? result.content) as object | undefined;
	return resultMemo.get(
		owner,
		[result.content, result.isError, options.expanded, options.isPartial, args?.action, args?.task],
		() => describeConveneResult(result, options, args),
	);
}
