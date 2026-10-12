/**
 * FORK(council): native (TSP) views of the Model Hub's Council roster ({@link ./model-hub.fork}).
 *
 * Pure builders over a {@link CouncilNativeView} that `ModelHubFork` assembles from its validated
 * roster. The hub's picker items, group heads, preview, action bar, and non-picker list rows
 * delegate here through `FORK(council)` hooks; the ANSI rows stay in `model-hub.fork.ts`.
 */
import { ThinkingLevel } from "@oh-my-pi/pi-agent-core";
import type { Model } from "@oh-my-pi/pi-ai";
import type { TspPickerAction, TspPickerGroup, TspPickerItem, TspSpan, TspTone } from "@oh-my-pi/pi-wire";
import type { KeyName } from "../key-hint-format";
import { compact, kv, node, span, stableKey, text } from "../native/describe";
import type { NativeChild, NativeNode } from "../native/node";
import { actionHint, hintsRow, type NativeHint } from "../native/overlay";
import { pickerAction } from "../native/picker";
import { theme } from "../theme/theme";
import { getConfiguredThinkingLevelMetadata } from "../thinking";
import type { RoleAssignment, RoleAssignments } from "./model-browser";
import type { CouncilMemberSetting, CouncilRow } from "./model-hub.fork";

/** The roster snapshot every builder reads; built per call by `ModelHubFork`. */
export interface CouncilNativeView {
	readonly roles: RoleAssignments;
	readonly cycleOrder: readonly string[];
	readonly rounds: 1 | 2;
	/** Project-scoped roster: roster rows render read-only. */
	readonly rowsLocked: boolean;
	/** The validated roster, in persisted order. */
	readonly members: readonly CouncilMemberSetting[];
	/** Sanitized display label of a council role (`modelTags` name, else the stable Council label). */
	label(role: string): string;
	/** Rounds a member actually serves under `council.rounds`; empty means inert. */
	memberRounds(member: CouncilMemberSetting): number[];
	/** Scope that supplies an explicit model assignment; undefined when unassigned or auto-selected. */
	provenance(role: string): "global" | "project" | undefined;
	/** The status-row copy the ANSI hub shows for `row`. */
	statusText(row: CouncilRow): string | undefined;
	sanitize(text: string): string;
}

type Badge = NonNullable<TspPickerItem["badges"]>[number];

const LOCKED_REASON = "Read-only until the roster moves to global config";
const ADD_REVIEWER_LABEL = "Add reviewer…";

/** Stable picker/list id of a Council row, from its identity rather than its position. */
export function councilRowKey(row: CouncilRow): string {
	switch (row.kind) {
		case "sectionHeader":
			return "council:header";
		case "councilNotice":
			return `council:notice:${row.action ?? stableKey(row.text)}`;
		case "councilLead":
			return `council:lead:${row.role}`;
		case "councilRounds":
			return "council:rounds";
		case "councilAdvisor":
			return `council:advisor:${row.scope}`;
		case "councilRoundHeader":
			return `council:round:${row.group}`;
		case "councilRole":
			return `council:member:${row.member.role}`;
		case "newCouncilMember":
			return "council:new";
	}
}

/** The role's explicit assignment; an auto-selected fallback reads as unassigned, as in the ANSI rows. */
function explicitAssignment(view: CouncilNativeView, role: string): RoleAssignment | undefined {
	const assignment = view.roles[role];
	return assignment && !assignment.autoSelected ? assignment : undefined;
}

function selectorText(view: CouncilNativeView, assignment: RoleAssignment): string {
	return `${view.sanitize(assignment.model.provider)}/${view.sanitize(assignment.model.id)}`;
}

/** Effort label, or undefined when the role inherits the session's level. */
function effortLabel(assignment: RoleAssignment): string | undefined {
	return assignment.thinkingLevel === ThinkingLevel.Inherit
		? undefined
		: getConfiguredThinkingLevelMetadata(assignment.thinkingLevel).label;
}

/** Item detail: the explicitly assigned model as a mono selector, else the row's unassigned copy. */
function modelDetail(view: CouncilNativeView, role: string, unassigned: string): TspSpan[] {
	const assignment = explicitAssignment(view, role);
	return assignment ? [span(selectorText(view, assignment), "mono")] : [span(view.sanitize(unassigned), "dim")];
}

/** Thinking column fact, matching the generic role items; the model itself is the item detail. */
function effortFacts(view: CouncilNativeView, role: string): { facts: Record<string, string> } | undefined {
	const assignment = explicitAssignment(view, role);
	const effort = assignment ? effortLabel(assignment) : undefined;
	return effort ? { facts: { thinking: effort } } : undefined;
}

/** Provenance and quick-cycle badges shared by the lead and member rows. */
function roleBadges(view: CouncilNativeView, role: string, leading: Badge[]): Badge[] {
	const badges = leading;
	const source = view.provenance(role);
	if (source) badges.push({ text: source, tone: "muted", title: `Model assigned in ${source} settings` });
	const cycleIndex = view.cycleOrder.indexOf(role);
	if (cycleIndex >= 0) {
		badges.push({
			text: `cycle ${cycleIndex + 1}`,
			tone: "accent",
			title: `Stop ${cycleIndex + 1} of the quick-switch cycle`,
		});
	}
	return badges;
}

/** `R1,2` membership badge, or `inactive` for a member pinned past `council.rounds`. */
function roundsBadge(view: CouncilNativeView, member: CouncilMemberSetting): Badge {
	const served = view.memberRounds(member);
	if (served.length === 0) {
		return {
			text: "inactive",
			tone: "muted",
			title: `Pinned to round ${member.round}, past council.rounds ${view.rounds}; it never runs`,
		};
	}
	return {
		text: `R${served.join(",")}`,
		tone: "muted",
		title: `Reviews in round${served.length === 1 ? "" : "s"} ${served.join(", ")}`,
	};
}

/** The picker item of a selectable Council row; undefined for the rows that become group heads. */
export function councilPickerItem(row: CouncilRow, id: string, view: CouncilNativeView): TspPickerItem | undefined {
	switch (row.kind) {
		case "sectionHeader":
		case "councilRoundHeader":
			return undefined;
		case "councilNotice": {
			const label = view.sanitize(row.text);
			if (row.action !== undefined) return { id, label, icon: "folder", tone: "accent" };
			return {
				id,
				label,
				icon: row.severity === "error" ? "x-circle" : "warn",
				tone: row.severity,
				disabled: "Explains what to fix; it changes nothing",
			};
		}
		case "councilLead": {
			const assigned = explicitAssignment(view, row.role) !== undefined;
			const badges = roleBadges(view, row.role, []);
			return {
				id,
				label: view.label(row.role),
				detail: modelDetail(view, row.role, row.fallbackText),
				dot: assigned ? "success" : "muted",
				title: assigned ? "Delegated: judges in its own child agent" : "Unassigned: the main session adjudicates",
				...effortFacts(view, row.role),
				...(assigned ? {} : { tone: "muted" as const }),
				...(badges.length > 0 ? { badges } : {}),
			};
		}
		case "councilRounds":
			return {
				id,
				label: "Rounds",
				detail: `${row.rounds} review round${row.rounds === 1 ? "" : "s"}`,
				chips: ([1, 2] as const).map(value => ({
					text: String(value),
					...(value === row.rounds ? { on: true } : {}),
				})),
				...(row.invalid ? { badges: [{ text: "invalid council.rounds; using 1", tone: "warning" as const }] } : {}),
				...(view.rowsLocked ? { disabled: LOCKED_REASON } : {}),
			};
		case "councilAdvisor":
			return {
				id,
				label: view.sanitize(row.label),
				icon: "advisor",
				detail: row.scope === "reviewers" ? "watches reviewer turns" : "watches a delegated adjudicator",
				badges: [{ text: row.enabled ? "on" : "off", tone: row.enabled ? "success" : "muted" }],
				...(row.enabled ? {} : { tone: "muted" as const }),
			};
		case "councilRole": {
			const { member } = row;
			const label = view.label(member.role);
			const active = member.enabled && view.memberRounds(member).length > 0;
			const leading: Badge[] = [roundsBadge(view, member)];
			if (!member.enabled) {
				leading.push({ text: "disabled", tone: "muted", title: "Stays configured but never runs" });
			}
			if (row.roundFault) {
				leading.push({ text: "invalid round", tone: "warning", title: "Fix it, or press r to repin" });
			}
			return {
				id,
				label,
				detail: modelDetail(view, member.role, "unassigned"),
				...(label !== member.role ? { title: `Role id ${view.sanitize(member.role)}` } : {}),
				dot: member.enabled ? "success" : "muted",
				...effortFacts(view, member.role),
				badges: roleBadges(view, member.role, leading),
				...(active ? {} : { tone: "muted" as const }),
				...(view.rowsLocked ? { disabled: LOCKED_REASON } : {}),
			};
		}
		case "newCouncilMember":
			return { id, label: ADD_REVIEWER_LABEL, icon: "plus", tone: "muted" };
	}
}

/** Header spans of the Council section: `Council · 2/3 enabled · rounds 2`. */
function sectionHeadLabel(row: Extract<CouncilRow, { kind: "sectionHeader" }>, view: CouncilNativeView): TspSpan[] {
	const label: TspSpan[] = [span(view.sanitize(row.label))];
	for (const segment of row.segments) {
		label.push(span(" · ", "dim"), span(view.sanitize(segment.text), segment.tone));
	}
	return label;
}

/** `Round N` head copy, flagged when the round is parked past `council.rounds` or has nobody in it. */
function roundHeadLabel(row: Extract<CouncilRow, { kind: "councilRoundHeader" }>): TspSpan[] {
	const label: TspSpan[] = [span(`Round ${row.group}`)];
	if (row.inactive) label.push(span(" · inactive", "dim"));
	else if (row.empty) label.push(span(" · no reviewer assigned; a council run will refuse", "warning"));
	return label;
}

/** The picker group head a Council header row becomes; undefined for every other row. */
export function councilGroupHead(row: CouncilRow, view: CouncilNativeView): TspPickerGroup | undefined {
	if (row.kind === "sectionHeader") return { group: "council", label: sectionHeadLabel(row, view) };
	if (row.kind !== "councilRoundHeader") return undefined;
	const count = view.members.filter(member => (member.round === 2 ? 2 : 1) === row.group).length;
	return { group: `council-round-${row.group}`, label: roundHeadLabel(row), count };
}

/** Action-bar buttons for the selected Council row; each id is `council:<verb>` and runs that key's path. */
export function councilRowActions(row: CouncilRow, view: CouncilNativeView): TspPickerAction[] {
	const act = (
		verb: CouncilRowVerb,
		label: string,
		key: string,
		opts?: Omit<TspPickerAction, "id" | "label" | "keys">,
	) => pickerAction(`council:${verb}`, label, key, opts);
	switch (row.kind) {
		case "councilLead":
			return compact([
				act("activate", "Assign model", "enter", { primary: true }),
				act("rename", "Rename", "n"),
				explicitAssignment(view, row.role) ? act("unassign", "Clear to default", "x") : undefined,
			]);
		case "councilRounds":
			return [
				act(
					"activate",
					row.rounds === 1 ? "Use 2 rounds" : "Use 1 round",
					"enter",
					view.rowsLocked ? { primary: true, disabled: LOCKED_REASON } : { primary: true },
				),
			];
		case "councilAdvisor":
			return [act("activate", row.enabled ? "Turn off" : "Turn on", "enter", { primary: true })];
		case "councilRole": {
			if (view.rowsLocked) {
				return [act("activate", "Assign model", "enter", { primary: true, disabled: LOCKED_REASON })];
			}
			const { member } = row;
			const index = view.members.findIndex(candidate => candidate.role === member.role);
			return compact([
				act("activate", "Assign model", "enter", { primary: true }),
				act("toggle", member.enabled ? "Disable" : "Enable", "space"),
				act("round", `Pin to round ${member.round === 1 ? 2 : 1}`, "r"),
				act("earlier", "Move up", "[", index <= 0 ? { disabled: "Already first" } : undefined),
				act("later", "Move down", "]", index >= view.members.length - 1 ? { disabled: "Already last" } : undefined),
				act("rename", "Rename", "n"),
				explicitAssignment(view, member.role) ? act("unassign", "Unassign", "x") : undefined,
				act("remove", "Remove", "delete", { danger: true }),
			]);
		}
		case "councilNotice":
			return row.action === "moveToGlobal"
				? [act("activate", "Move roster to global", "enter", { primary: true })]
				: [];
		case "newCouncilMember":
			return [act("activate", "Add reviewer", "enter", { primary: true })];
		case "sectionHeader":
		case "councilRoundHeader":
			return [];
	}
}

/** Commands a Council row runs; keys, action-bar buttons, and stale role actions all map onto these. */
export type CouncilRowVerb = "activate" | "toggle" | "remove" | "earlier" | "later" | "unassign" | "round" | "rename";

const COUNCIL_ROW_VERBS: Record<CouncilRowVerb, true> = {
	activate: true,
	toggle: true,
	remove: true,
	earlier: true,
	later: true,
	unassign: true,
	round: true,
	rename: true,
};

/** The verb a `council:<verb>` picker action carries, if it is one. */
export function councilActionVerb(act: string): CouncilRowVerb | undefined {
	if (!act.startsWith("council:")) return undefined;
	const verb = act.slice("council:".length);
	return Object.hasOwn(COUNCIL_ROW_VERBS, verb) ? (verb as CouncilRowVerb) : undefined;
}

/** Key hints of the selected Council row: the native twin of the ANSI `rowHint` copy. */
export function councilRowHints(row: CouncilRow, rowsLocked: boolean): NativeHint[] {
	const keys = (label: string, ...ids: KeyName[]): NativeHint => ({ keys: ids, label });
	const rows = actionHint(["tui.select.up", "tui.select.down"], "rows");
	const providers = keys("providers", "left");
	const readOnly = keys(LOCKED_REASON.toLowerCase());
	switch (row.kind) {
		case "councilNotice":
			return compact([
				rows,
				row.action === "moveToGlobal"
					? keys("move roster to global config", "enter")
					: keys("council configuration needs fixing"),
				providers,
			]);
		case "councilLead":
			return compact([
				rows,
				keys("model", "enter"),
				keys("rename", "n"),
				keys("clear to the default", "x"),
				providers,
			]);
		case "councilAdvisor":
			return compact([rows, keys("toggle the advisor for this role", "enter", "space"), providers]);
		case "councilRole":
			return rowsLocked
				? compact([rows, readOnly, providers])
				: compact([
						rows,
						keys("model", "enter"),
						keys("toggle", "space"),
						keys("round", "r"),
						keys("reorder", "[", "]"),
						keys("rename", "n"),
						keys("unassign", "x"),
						keys("remove", "delete"),
					]);
		case "councilRounds":
			return rowsLocked
				? compact([rows, readOnly, providers])
				: compact([rows, keys("toggle", "enter", "space"), keys("set 1 or 2 rounds", "[", "]"), providers]);
		case "newCouncilMember":
			return compact([rows, keys("name + add reviewer", "enter"), providers]);
		case "sectionHeader":
		case "councilRoundHeader":
			return [];
	}
}

/** The selected Council row's preview: its settings as facts, what they mean, and its keys. */
export function councilPreview(
	row: CouncilRow,
	view: CouncilNativeView,
	modelPreview: (model: Model) => readonly NativeChild[],
): NativeChild[] {
	const children: NativeChild[] = [];
	const title = (value: string) => text(value, { role: "omp.picker.title" });
	const paragraph = (value: string, tone = "muted") => text([span(value, tone)], { wrap: "word" });
	const status = view.statusText(row);
	switch (row.kind) {
		case "councilLead": {
			const assignment = explicitAssignment(view, row.role);
			if (assignment) children.push(...modelPreview(assignment.model));
			else children.push(title(view.label(row.role)));
			children.push(
				...compact([
					kv([
						["Role", view.label(row.role)],
						["Model", assignment ? selectorText(view, assignment) : view.sanitize(row.fallbackText)],
						["Effort", assignment ? (effortLabel(assignment) ?? "inherit") : undefined],
						["Mode", assignment ? "delegated child agent" : "main session"],
						["Source", view.provenance(row.role)],
					]),
				]),
				paragraph(
					assignment
						? "A delegated adjudicator judges the findings in its own child agent on this model."
						: "Unassigned, your main session adjudicates /council runs in-session. An agent-convened run cannot, so it delegates to a child pinned to the main session model.",
				),
			);
			break;
		}
		case "councilRole": {
			const { member } = row;
			const assignment = explicitAssignment(view, member.role);
			const served = view.memberRounds(member);
			if (assignment) children.push(...modelPreview(assignment.model));
			else children.push(title(view.label(member.role)), paragraph("No model assigned yet."));
			children.push(
				...compact([
					kv([
						["Reviewer", view.label(member.role)],
						["Role id", view.sanitize(member.role)],
						["Model", assignment ? selectorText(view, assignment) : "unassigned"],
						["Effort", assignment ? (effortLabel(assignment) ?? "inherit") : undefined],
						[
							"Rounds",
							served.length > 0
								? served.join(", ")
								: `inactive (pinned to round ${member.round}, council.rounds is ${view.rounds})`,
						],
						["Enabled", member.enabled ? "yes" : "no (stays configured, never runs)"],
						["Source", view.provenance(member.role)],
						["Roster", view.rowsLocked ? "project scope (read-only)" : "global"],
					]),
				]),
			);
			if (row.roundFault) {
				children.push(paragraph("Invalid round pin; fix it in council.members, or press r to repin.", "warning"));
			}
			break;
		}
		case "councilRounds":
			children.push(
				title("Review rounds"),
				...compact([kv([["Rounds", String(row.rounds)]])]),
				paragraph(
					"A member with no round pin reviews in every configured round; one pinned past council.rounds stays in the roster but never runs.",
				),
			);
			if (row.invalid) children.push(paragraph("council.rounds holds an invalid value; the hub uses 1.", "warning"));
			break;
		case "councilAdvisor":
			children.push(
				title(view.sanitize(row.label)),
				...compact([kv([["State", row.enabled ? "on" : "off"]])]),
				paragraph(
					row.scope === "reviewers"
						? "Attaches the advisor model role to every reviewer, clamped to the reviewer's read-only tools; its spend is billed to that reviewer."
						: "Attaches the advisor model role to a delegated adjudicator only; a main-session adjudicator follows the global advisor setting.",
				),
			);
			break;
		case "councilNotice":
			children.push(
				title(row.action !== undefined ? "Move roster" : "Council configuration"),
				paragraph(view.sanitize(row.text), row.action !== undefined ? "accent" : row.severity),
			);
			break;
		case "newCouncilMember":
			children.push(
				title("Add reviewer"),
				paragraph("Choose the review round, then pick the model the new reviewer runs on."),
			);
			break;
		case "sectionHeader":
		case "councilRoundHeader":
			return children;
	}
	if (status && row.kind !== "newCouncilMember") children.push(paragraph(status, "dim"));
	children.push(hintsRow(councilRowHints(row, view.rowsLocked), "councilHints"));
	return children;
}

const TONE_SPAN_STYLE: Record<TspTone, string> = {
	neutral: "muted",
	accent: "accent",
	info: "accent",
	success: "success",
	warning: "warning",
	error: "error",
	pending: "accent",
	muted: "dim",
	user: "accent",
};

/** A Council row in the non-picker `list`: group heads become labelled rules, the rest list items. */
export function councilListRow(row: CouncilRow, key: string, view: CouncilNativeView): NativeNode {
	const head = councilGroupHead(row, view);
	if (head) return node("rule", { label: head.label }, undefined, key);
	const picked = councilPickerItem(row, key, view);
	if (!picked) return node("rule", undefined, undefined, key);
	const label: TspSpan[] = [];
	if (picked.dot) {
		const enabled = picked.dot === "success";
		label.push(span(`${enabled ? theme.status.enabled : theme.status.shadowed} `, enabled ? "success" : "dim"));
	}
	const labelText = typeof picked.label === "string" ? picked.label : picked.label.map(part => part.t).join("");
	label.push(span(labelText, picked.tone ? TONE_SPAN_STYLE[picked.tone] : undefined));
	const value: TspSpan[] = [];
	const push = (part: TspSpan) => {
		if (value.length > 0) value.push(span("  "));
		value.push(part);
	};
	for (const chip of picked.chips ?? []) push(span(chip.text, chip.on ? "accent strong" : "dim"));
	if (typeof picked.facts?.thinking === "string") push(span(picked.facts.thinking, "dim"));
	for (const badge of picked.badges ?? []) push(span(badge.text, badge.tone ? TONE_SPAN_STYLE[badge.tone] : "dim"));
	return node(
		"item",
		{
			label,
			...(picked.detail !== undefined ? { detail: picked.detail } : {}),
			...(picked.icon ? { icon: picked.icon } : {}),
			...(value.length > 0 ? { value } : {}),
			...(picked.disabled !== undefined ? { disabled: true } : {}),
		},
		undefined,
		key,
	);
}
