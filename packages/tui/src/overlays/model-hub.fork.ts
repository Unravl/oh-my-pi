/**
 * FORK(council): local-only additions to the /models hub ({@link ./model-hub}).
 *
 * `model-hub.ts` stays upstream code plus a handful of `FORK(...)` hooks that construct
 * {@link ModelHubFork} and delegate to it. Everything else the fork adds lives here: the Council
 * roster editor (rows, keys, strips, status and footer text), the role-provenance badge, the
 * capped role-label column, wheel panning of the Roles pane, and display sanitizing.
 *
 * The host-side council grammar (`council/config` in coding-agent) cannot be imported from tui,
 * so the small pieces the editor needs before any host callback runs are mirrored below.
 */
import { ThinkingLevel } from "@oh-my-pi/pi-agent-core";
import type { Model } from "@oh-my-pi/pi-ai";
import { isRecord, sanitizeText } from "@oh-my-pi/pi-utils";
import type { TspPickerAction, TspPickerGroup, TspPickerItem, TspPickerProps, TspSpan } from "@oh-my-pi/pi-wire";
import { Input } from "../components/input";
import { matchesSelectCancel, matchesSelectDown, matchesSelectUp } from "../keybinding-matchers";
import { extractPrintableText, matchesKey } from "../keys";
import { col, node, span, text } from "../native/describe";
import type { NativeChild, NativeNode } from "../native/node";
import { actionHint, type NativeHint } from "../native/overlay";
import { CLOSE_ACTION, type PickerEvent, pickerAction } from "../native/picker";
import { shortenPath, thinkingLevelGlyph } from "../render/render-utils";
import { theme } from "../theme/theme";
import { getConfiguredThinkingLevelMetadata } from "../thinking";
import { truncateToWidth, visibleWidth } from "../utils";
import { type HubFrame, moveStripSelection, type StripChip } from "./hub-frame";
import type { RoleAssignment, RoleAssignments } from "./model-browser";
import type { ModelHubCallbacks, ModelHubSource, ModelRoleSelectionScope } from "./model-hub";
import {
	type CouncilNativeView,
	type CouncilRowVerb,
	councilActionVerb,
	councilGroupHead,
	councilListRow,
	councilPickerItem,
	councilPreview,
	councilRowActions,
	councilRowHints,
	councilRowKey,
} from "./model-hub-native.fork";

export { councilRowKey };

// ═══════════════════════════════════════════════════════════════════════════
// Host contract
// ═══════════════════════════════════════════════════════════════════════════

/** Which reviewer group a roster row renders under. */
type CouncilRoundGroup = 1 | 2;
/** Per-role advisor toggles surfaced beside the Council roster. */
export type CouncilAdvisorScope = "reviewers" | "adjudicator";

/** Structural view of one persisted council roster row (`council.members[]`). */
export interface CouncilMemberSetting {
	role: string;
	enabled: boolean;
	/** Pinned review round; omitted means every configured round. */
	round?: 1 | 2;
}

/** Host-validated view of the `council.*` settings consumed by the roster editor. */
export interface CouncilConfigView {
	members: CouncilMemberSetting[];
	rounds: 1 | 2;
	advisor: Record<CouncilAdvisorScope, boolean>;
}

/** Resolution of a council member's explicitly configured selector chain. */
export type CouncilMemberSelectorResolution =
	| { kind: "unassigned" }
	| { kind: "invalid"; selectorCount: number }
	| { kind: "resolved"; selector: string };

/** Settings capabilities the Council editor needs; absent on {@link ModelHubSource}, the editor stays empty. */
export interface ModelHubCouncilSource {
	/** Role-id → user-facing display name (`modelTags`); the hub is where that name is authored. */
	readonly modelTags: Readonly<Record<string, string>>;
	/** Effective raw setting value, using its schema default only when absent. */
	getRawValue(path: string): unknown;
	/** Read a scoped raw setting with its configuration provenance (`configured`, scope value, parent-blocked). */
	getRawSetting(
		path: string,
		scope?: "global" | "project",
	): {
		configured: boolean;
		value: unknown;
		blockedByParent?: boolean;
	};
	/** Project file that defines `path`, when it is defined at project scope. */
	getProjectSettingSource(path: string): string | undefined;
	getGlobalConfigPath(): string;
	/** Strictly validate the `council.*` settings; throws with a human-readable remedy on the first fault. */
	parseCouncilConfig(): CouncilConfigView;
	/** Resolve a council roster slot's or lead's explicitly configured selector chain. */
	resolveCouncilMemberSelector(role: string): CouncilMemberSelectorResolution;
	/** True while `council.members` is misplaced in project settings, which locks roster rows. */
	isProjectScopedCouncilRoster(): boolean;
	/** Stable display label for a council roster slot or lead (`Reviewer N`, `Adjudicator`, …). */
	councilRoleLabel(role: string): string;
}

/** Council persistence callbacks, merged into {@link ModelHubCallbacks}. */
export interface ModelHubCouncilCallbacks {
	/** Persist the ordered council roster. Model assignments continue through onAssign/onUnassign. */
	onCouncilRosterChange?: (members: CouncilMemberSetting[]) => void;
	/** Persist `council.rounds`. */
	onCouncilRoundsChange?: (rounds: 1 | 2) => void;
	/** Persist one `council.advisor.*` toggle. */
	onCouncilAdvisorChange?: (scope: CouncilAdvisorScope, enabled: boolean) => void;
	/** Persist a role's user-facing display name in `modelTags`; `undefined` clears it back to the role id. */
	onRoleDisplayNameChange?: (role: string, name: string | undefined) => void;
	/**
	 * Drop a project-scoped `council.members` key. The hub calls this only after
	 * it has observed the global roster write land, so a failed destination write
	 * leaves the project roster untouched.
	 */
	onCouncilRosterProjectClear?: () => Promise<void>;
}

declare module "./model-hub" {
	interface ModelHubSource {
		/** FORK(council): Council roster settings; the hub shows no Council section without it. */
		readonly council?: ModelHubCouncilSource;
	}
	interface ModelHubCallbacks extends ModelHubCouncilCallbacks {}
	interface ModelHubOptions {
		/** FORK(council): open directly on the requested Roles subsection. */
		initialSection?: "council";
	}
}

/**
 * A Council row of the Roles view, carried by the hub's single `council` row variant.
 * `sectionHeader` and `councilRoundHeader` rows are presentation-only and never receive focus.
 */
export type CouncilRow =
	| { kind: "sectionHeader"; label: string; segments: readonly HeaderSegment[] }
	| { kind: "councilNotice"; severity: "error" | "warning"; text: string; action?: "moveToGlobal" }
	| { kind: "councilLead"; role: string; label: string; fallbackText: string }
	| { kind: "councilAdvisor"; scope: CouncilAdvisorScope; label: string; enabled: boolean }
	| { kind: "councilRoundHeader"; group: CouncilRoundGroup; inactive: boolean; empty: boolean }
	| { kind: "councilRole"; member: CouncilMemberSetting; group: CouncilRoundGroup; roundFault: boolean }
	| { kind: "councilRounds"; rounds: 1 | 2; invalid: boolean }
	| { kind: "newCouncilMember" };

/**
 * The hub's `RolesRow` variant wrapping a {@link CouncilRow}. `role` is the role the row edits (`""`
 * when none) so upstream code that reads `row.role` after excluding a few kinds keeps compiling;
 * Council rows never reach it, because {@link ModelHubFork.handleRolesKey} takes their keys first.
 */
export interface CouncilRolesRow {
	kind: "council";
	role: string;
	row: CouncilRow;
}

/** Structural view of any hub `RolesRow`: only the `council` variant carries `row`. */
type RolesRowLike = { readonly kind: string; readonly row?: CouncilRow };

/** What the hub lends the fork. Every member is read lazily, so the fork can be built in a field initializer. */
export interface ModelHubForkHost {
	settings(): ModelHubSource;
	callbacks(): ModelHubCallbacks;
	frame(): HubFrame;
	requestRender(): void;
	/** Rebuild roles, rows, and the sidebar after a settings mutation. */
	refresh(): void;
	rows(): readonly RolesRowLike[];
	roleIndex(): number;
	setRoleIndex(index: number): void;
	/** Switch the body into assign mode for `role`. */
	startAssign(role: string): void;
	/** Clamp a roles row to `width`; the bg band is reserved for mouse hover. */
	finishRow(line: string, width: number, hovered: boolean): string;
}

/** Per-row render inputs the hub's Roles loop already computed. */
export interface CouncilRowContext {
	selected: boolean;
	hovered: boolean;
	cursor: string;
	width: number;
	labelWidth: number;
	cycleOrder: readonly string[];
	roles: RoleAssignments;
}

// ═══════════════════════════════════════════════════════════════════════════
// Constants and pure helpers
// ═══════════════════════════════════════════════════════════════════════════

/** One status segment of a Roles section header, joined by dim separators. */
interface HeaderSegment {
	text: string;
	tone: "dim" | "warning";
}

/**
 * How an invalid council roster is presented. `salvaged` keeps the rows editable
 * because editing them is the repair; `projectScope` needs the roster relocated,
 * which no row edit can do (roster writes always target global settings);
 * `blocked` withholds the rows because `council.members` is not a list of
 * records at all.
 */
type CouncilFaultKind = "salvaged" | "projectScope" | "blocked";

/** Footer strips the Council editor owns while they are open. */
type CouncilStrip =
	| {
			/**
			 * Round chooser shown before a new reviewer is added. Nothing is being assigned yet, so it
			 * carries no model item.
			 */
			kind: "round";
			chips: RoundChip[];
			index: number;
	  }
	| { kind: "displayName"; role: string; input: Input };

interface RoundChip extends StripChip<"councilRound"> {
	round: CouncilRoundGroup;
}

const COUNCIL_ERROR_MAX_LENGTH = 320;
/** Council display names: the role-name grammar plus interior spaces for multi-word labels. */
const COUNCIL_DISPLAY_NAME_PATTERN = /^[A-Za-z][\w-]*(?: [\w-]+)*$/;
const COUNCIL_DISPLAY_NAME_MAX_LENGTH = 48;
/** The role-label column never takes more than this fraction of the pane. */
const ROLE_LABEL_COLUMN_DIVISOR = 3;

// Pure council-roster grammar mirrored from the host's `council/config` module — the hub renders
// and validates rows with it before any host callback runs. Keep in lockstep with the original.
/** Council leads with a Model Hub row. The planner is always the main session, so it has none. */
const COUNCIL_LEAD_ROLES: readonly string[] = ["adjudicator"];
/** Ids no new role may take: every lead, plus `planner`, which stays reserved as a roster id. */
const COUNCIL_RESERVED_ROLES: readonly string[] = ["planner", ...COUNCIL_LEAD_ROLES];
/** Representability ceiling on reviewers that actually run in a configured round. */
const COUNCIL_MAX_ACTIVE_REVIEWERS = 64;

/** Rounds a member would actually serve under `configuredRounds`; empty means parked/inert. */
function councilMemberRounds(member: Pick<CouncilMemberSetting, "round">, configuredRounds: number): number[] {
	if (member.round === undefined) {
		return Array.from({ length: Math.max(0, configuredRounds) }, (_unused, index) => index + 1);
	}
	return member.round <= configuredRounds ? [member.round] : [];
}

/** How many roster members would actually run under `configuredRounds`. */
function countActiveCouncilMembers(
	members: readonly Pick<CouncilMemberSetting, "enabled" | "round">[],
	configuredRounds: number,
): number {
	let count = 0;
	for (const member of members) {
		if (!member.enabled) continue;
		if (councilMemberRounds(member, configuredRounds).length === 0) continue;
		count++;
	}
	return count;
}

/** Strip terminal controls and collapse user-authored text to one display line. */
function sanitizeInline(text: string): string {
	return sanitizeText(text)
		.replace(/[\r\n\t]+/g, " ")
		.replace(/\s+/g, " ")
		.trim();
}

/** Pad (or truncate) a sanitized label to the role-label column. */
function padLabel(label: string, width: number): string {
	const shown = truncateToWidth(sanitizeInline(label), width);
	return `${shown}${" ".repeat(Math.max(0, width - visibleWidth(shown)))}`;
}

/** Choice track (`● on | ○ off`) shared by the rounds and advisor rows. */
function choiceTrack<T>(values: readonly T[], current: T, label: (value: T) => string): string {
	return values
		.map(value =>
			value === current
				? theme.fg("accent", `${theme.status.enabled}${label(value)}`)
				: theme.fg("dim", `${theme.status.shadowed}${label(value)}`),
		)
		.join(theme.fg("dim", " | "));
}

/**
 * Wheel panning of the Roles pane: the viewport moves while the cursor stays put, until the cursor
 * next moves and the view follows it again.
 */
class RolesWheelPan {
	#pan: { index: number; start: number } | undefined;

	wheel(roleIndex: number, scrollStart: number, delta: number): void {
		const base = this.#pan?.index === roleIndex ? this.#pan.start : scrollStart;
		this.#pan = { index: roleIndex, start: Math.max(0, base + delta) };
	}

	/** The panned window start clamped to the list, or `undefined` once the cursor has moved. */
	start(roleIndex: number, viewHeight: number, total: number): number | undefined {
		if (this.#pan?.index !== roleIndex) {
			this.#pan = undefined;
			return undefined;
		}
		this.#pan.start = Math.max(0, Math.min(this.#pan.start, total - viewHeight));
		return this.#pan.start;
	}
}

// ═══════════════════════════════════════════════════════════════════════════
// Fork controller
// ═══════════════════════════════════════════════════════════════════════════

/** Council roster editor plus the fork's Roles-pane tweaks, driven by `FORK` hooks in the hub. */
export class ModelHubFork {
	readonly #host: ModelHubForkHost;
	/** Wheel panning of the Roles pane; the hub's scroll window consults it before following the cursor. */
	readonly rolesPan = new RolesWheelPan();

	#members: CouncilMemberSetting[] = [];
	#rosterRoleIds = new Set<string>();
	#fault: { kind: CouncilFaultKind; message: string } | undefined;
	#rounds: 1 | 2 = 1;
	/** `council.rounds` holds a value outside 1|2; the rounds row says so. */
	#roundsInvalid = false;
	/**
	 * Raw `round` values a salvaged row carried that are not `1 | 2`, keyed by role. Held apart from
	 * {@link #members} — which stays the validated view the grouping and rendering read — and
	 * re-attached on every roster write, so an unrelated edit cannot erase a pin the user still has
	 * to repair.
	 */
	#malformedRounds = new Map<string, unknown>();
	/**
	 * The salvaged rows are not a faithful copy of `council.members`: at least one entry was dropped
	 * or could not be read at all. Relocating the roster in that state would write the reduced copy
	 * to global and then drop the project key, destroying the unreadable entries, so the move is
	 * refused while this is set.
	 */
	#salvageLossy = false;
	/**
	 * Enabled roster roles that would actually run and whose model role does not resolve to exactly
	 * one selector. An inert member — disabled, or pinned past `council.rounds` — never runs, so its
	 * missing assignment blocks nothing and is not counted.
	 */
	#unassignedCount = 0;
	/** `council.advisor.*`, read with the same tolerance as `council.rounds`. */
	#advisor: Record<CouncilAdvisorScope, boolean> = { reviewers: false, adjudicator: false };
	/** Transient council notice on the status row: a scope warning or a failed roster move. */
	#statusNotice: { text: string; tone: "warning" | "error" } | undefined;
	#strip: CouncilStrip | null = null;

	constructor(host: ModelHubForkHost) {
		this.#host = host;
	}

	get #source(): ModelHubCouncilSource | undefined {
		return this.#host.settings().council;
	}

	/**
	 * True while the roster is project-scoped: roster rows render, but editing them would write the
	 * wrong file. Scoped to roster rows only — lead assignments write `modelRoles` and advisor
	 * toggles write `council.advisor.*`, neither of which the misplaced key affects.
	 */
	get #rowsLocked(): boolean {
		return this.#fault?.kind === "projectScope";
	}

	// ── Generic Roles-pane helpers ─────────────────────────────────────────

	/** Sidebar label of the Roles entry. */
	rolesEntryLabel(): string {
		return this.#source ? "Roles & Council" : "Roles";
	}

	/** Separators and council headers never take the cursor. */
	isSelectable(row: RolesRowLike | undefined): boolean {
		if (!row || row.kind === "separator") return false;
		return row.row?.kind !== "sectionHeader" && row.row?.kind !== "councilRoundHeader";
	}

	sanitize(text: string): string {
		return sanitizeInline(text);
	}

	/** Pad a role label to the (capped) label column, sanitized. */
	padLabel(label: string, width: number): string {
		return padLabel(label, width);
	}

	/** Dim `global`/`project` badge naming the scope that supplies an explicitly assigned role. */
	provenance(role: string, assignment: RoleAssignment | undefined): string {
		if (!assignment || assignment.autoSelected) return "";
		const source = this.#host.settings().getModelRoleSource(role);
		return source === "default" ? "" : theme.fg("dim", sanitizeInline(source));
	}

	/** Widen the label column for council rows, then cap it to a third of the pane. */
	labelWidth(base: number, width: number): number {
		let labelWidth = base;
		for (const { row } of this.#host.rows()) {
			if (row?.kind === "councilRole") {
				labelWidth = Math.max(labelWidth, visibleWidth(this.#displayLabel(row.member.role, true)));
			} else if (row?.kind === "councilLead" || row?.kind === "councilAdvisor") {
				labelWidth = Math.max(labelWidth, visibleWidth(row.label));
			}
		}
		return Math.min(labelWidth, Math.max(1, Math.floor(width / ROLE_LABEL_COLUMN_DIVISOR)));
	}

	// ── Data ───────────────────────────────────────────────────────────────

	/**
	 * Validate the roster strictly, then classify any failure so a broken config
	 * does not lock the editor. Invalid config never falls back to defaults; it
	 * falls back to the rows the user actually configured.
	 */
	reload(): void {
		this.#rosterRoleIds.clear();
		this.#roundsInvalid = false;
		this.#malformedRounds.clear();
		this.#salvageLossy = false;
		const source = this.#source;
		if (!source) {
			this.#members = [];
			this.#fault = undefined;
			this.#unassignedCount = 0;
			return;
		}
		try {
			const config = source.parseCouncilConfig();
			// `round` must survive: every roster mutation re-persists this whole array from these
			// records, so a field dropped here is durably erased on the next Space/[/]/Delete.
			this.#members = config.members.map(member => ({
				role: member.role,
				enabled: member.enabled,
				...(member.round === undefined ? {} : { round: member.round }),
			}));
			this.#rounds = config.rounds;
			this.#advisor = { ...config.advisor };
			for (const member of config.members) this.#rosterRoleIds.add(member.role);
			this.#fault = undefined;
		} catch (error) {
			const salvaged = this.#salvageMembers(source);
			const kind: CouncilFaultKind = source.isProjectScopedCouncilRoster()
				? "projectScope"
				: salvaged === null
					? "blocked"
					: "salvaged";
			this.#members = salvaged ?? [];
			for (const member of this.#members) this.#rosterRoleIds.add(member.role);
			let rawRounds: unknown;
			try {
				rawRounds = source.getRawValue("council.rounds");
			} catch {}
			this.#rounds = rawRounds === 2 ? 2 : 1;
			this.#roundsInvalid = rawRounds !== undefined && rawRounds !== 1 && rawRounds !== 2;
			this.#advisor = {
				reviewers: this.#rawAdvisorFlag(source, "reviewers"),
				adjudicator: this.#rawAdvisorFlag(source, "adjudicator"),
			};
			const message = error instanceof Error ? error.message : String(error);
			this.#fault = { kind, message: sanitizeInline(message).slice(0, COUNCIL_ERROR_MAX_LENGTH) };
		}
		// An unassigned lead is not unassigned work: it falls back to a documented default. Only a
		// lead that resolves to several selectors — which preflight refuses — is worth warning about.
		const invalidLeads = COUNCIL_LEAD_ROLES.reduce(
			(count, role) => count + (source.resolveCouncilMemberSelector(role).kind === "invalid" ? 1 : 0),
			0,
		);
		this.#unassignedCount =
			invalidLeads +
			this.#members.reduce(
				(count, member) =>
					count +
					(member.enabled &&
					councilMemberRounds(member, this.#rounds).length > 0 &&
					source.resolveCouncilMemberSelector(member.role).kind !== "resolved"
						? 1
						: 0),
				0,
			);
	}

	/** Read one advisor toggle tolerantly, so an unrelated config fault still renders the switches. */
	#rawAdvisorFlag(source: ModelHubCouncilSource, scope: CouncilAdvisorScope): boolean {
		try {
			return source.getRawValue(`council.advisor.${scope}`) === true;
		} catch {
			return false;
		}
	}

	/**
	 * Recover roster rows from a roster `parseCouncilConfig` rejected, so a
	 * per-member or rounds error stays repairable by editing the rows. Returns
	 * `null` only when `council.members` is not a list of records — the one fault
	 * no row edit can express. Recovered rows keep their configured `enabled`
	 * flag so a salvaged toggle round-trips instead of silently re-enabling.
	 *
	 * Every exit that loses an entry — an unreadable roster, an unreadable row, a
	 * row with no usable role — sets {@link #salvageLossy}, because the recovered
	 * rows are then a reduced copy the relocation must never treat as the whole
	 * roster.
	 */
	#salvageMembers(source: ModelHubCouncilSource): CouncilMemberSetting[] | null {
		let raw: unknown;
		try {
			raw = source.getRawValue("council.members");
		} catch {
			return this.#lossySalvage();
		}
		if (!Array.isArray(raw)) return this.#lossySalvage();
		const members: CouncilMemberSetting[] = [];
		const seen = new Set<string>();
		for (const entry of raw) {
			// Mid-loop: earlier iterations may already have recorded malformed pins, and those must
			// not outlive the members array they were keyed against.
			if (!isRecord(entry)) return this.#lossySalvage();
			if (typeof entry.role !== "string" || entry.role.length === 0 || seen.has(entry.role)) {
				this.#salvageLossy = true;
				continue;
			}
			seen.add(entry.role);
			// A malformed `round` is recorded rather than dropped: the validated view below leaves it
			// off so grouping stays honest, while `#persistMembers` writes the raw value back so an
			// unrelated edit cannot silently widen this member to every round.
			const round = entry.round === 1 || entry.round === 2 ? entry.round : undefined;
			if (round === undefined && entry.round !== undefined) {
				this.#malformedRounds.set(entry.role, entry.round);
			}
			members.push({
				role: entry.role,
				enabled: entry.enabled !== false,
				...(round === undefined ? {} : { round }),
			});
		}
		return members;
	}

	/**
	 * Abandon the salvage: no rows survive, so drop any malformed pins recorded so far to keep
	 * `keys(#malformedRounds) ⊆ roles(#members)` true, and mark the result lossy.
	 */
	#lossySalvage(): null {
		this.#malformedRounds.clear();
		this.#salvageLossy = true;
		return null;
	}

	/**
	 * Council leads and roster members are rendered in the Council section, so they must not also
	 * appear in the generic role list. A leftover `planner` assignment is no lead any more and stays
	 * listed here, where it can be cleared.
	 */
	genericRoles(roles: string[]): string[] {
		if (!this.#source) return roles;
		return roles.filter(role => !this.#rosterRoleIds.has(role) && !COUNCIL_LEAD_ROLES.includes(role));
	}

	/** A new generic role must not take a roster or reserved council id. */
	reservesRole(name: string): boolean {
		return this.#source !== undefined && (this.#rosterRoleIds.has(name) || COUNCIL_RESERVED_ROLES.includes(name));
	}

	/**
	 * Where to fix the roster. `council.members` carries no `/settings` UI
	 * metadata, so the remedy names files rather than a settings screen.
	 */
	#remedyLines(source: ModelHubCouncilSource, kind: CouncilFaultKind): { text: string; action?: "moveToGlobal" }[] {
		const globalPath = shortenPath(source.getGlobalConfigPath());
		if (kind === "salvaged") {
			return [{ text: `Fix it in the rows below, or edit council.members in ${globalPath}` }];
		}
		if (kind === "blocked") {
			return [{ text: `Council configuration is invalid; edit council.members in ${globalPath}` }];
		}
		const projectPath = shortenPath(source.getProjectSettingSource("council.members") ?? "the project configuration");
		return [
			{ text: `Project roster: ${projectPath}` },
			{ text: `Move roster to global config: ${globalPath}`, action: "moveToGlobal" },
		];
	}

	/**
	 * Groups to render, in reading order. A round pinned beyond `council.rounds` still gets a muted
	 * group so the parked member stays visible and editable instead of vanishing from the hub.
	 */
	#roundGroups(): CouncilRoundGroup[] {
		const groups: CouncilRoundGroup[] = [];
		for (const round of [1, 2] as const) {
			if (round <= this.#rounds || this.#members.some(member => member.round === round)) {
				groups.push(round);
			}
		}
		return groups.length > 0 ? groups : [1];
	}

	/**
	 * What the unassigned adjudicator falls back to. Rendered in place of `unassigned` so an
	 * adjudicator nobody pinned reads as configured — which it is — rather than broken.
	 */
	#leadFallbackText(roles: RoleAssignments): string {
		const model = roles.default?.model ?? roles.slow?.model;
		return model ? `main session model (${model.provider}/${model.id})` : "main session model";
	}

	/** The Council section, inserted after the generic roles' "+ New role…" row. */
	rows(roles: RoleAssignments): (CouncilRolesRow | { kind: "separator" })[] {
		const source = this.#source;
		if (!source) return [];
		const council = (row: CouncilRow): CouncilRolesRow => ({
			kind: "council",
			role: row.kind === "councilLead" ? row.role : row.kind === "councilRole" ? row.member.role : "",
			row,
		});
		const rows: (CouncilRolesRow | { kind: "separator" })[] = [{ kind: "separator" }];
		const fault = this.#fault;
		const enabledCount = this.#members.reduce((count, member) => count + (member.enabled ? 1 : 0), 0);
		// The header reports assignment, not health: preflight still checks
		// availability, tool support, and credentials before a run spends.
		const segments: HeaderSegment[] =
			fault?.kind === "blocked"
				? [{ text: "config error", tone: "dim" }]
				: [
						{ text: `${enabledCount}/${this.#members.length} enabled`, tone: "dim" },
						...(this.#unassignedCount > 0
							? [{ text: `${this.#unassignedCount} unassigned`, tone: "warning" as const }]
							: []),
						...(fault?.kind === "projectScope" ? [{ text: "project scope", tone: "warning" as const }] : []),
						{ text: `rounds ${this.#rounds}`, tone: "dim" },
					];
		rows.push(council({ kind: "sectionHeader", label: "Council", segments }));
		if (fault) {
			rows.push(
				council({
					kind: "councilNotice",
					severity: fault.kind === "salvaged" ? "warning" : "error",
					text: fault.message,
				}),
			);
			for (const remedy of this.#remedyLines(source, fault.kind)) {
				rows.push(
					council({ kind: "councilNotice", severity: "warning", text: remedy.text, action: remedy.action }),
				);
			}
		}
		if (fault?.kind === "blocked") return rows;
		rows.push(
			council({
				kind: "councilLead",
				role: "adjudicator",
				label: "Adjudicator",
				fallbackText: this.#leadFallbackText(roles),
			}),
			council({ kind: "councilRounds", rounds: this.#rounds, invalid: this.#roundsInvalid }),
			council({
				kind: "councilAdvisor",
				scope: "reviewers",
				label: "Reviewer advisor",
				enabled: this.#advisor.reviewers,
			}),
			council({
				kind: "councilAdvisor",
				scope: "adjudicator",
				label: "Adjudicator advisor",
				enabled: this.#advisor.adjudicator,
			}),
		);
		for (const group of this.#roundGroups()) {
			// A pin outside `council.rounds` keeps its own group.
			const members = this.#members.filter(member => (member.round === 2 ? 2 : 1) === group);
			const inactive = group > this.#rounds;
			rows.push(council({ kind: "councilRoundHeader", group, inactive, empty: members.length === 0 }));
			for (const member of members) {
				rows.push(
					council({ kind: "councilRole", member, group, roundFault: this.#malformedRounds.has(member.role) }),
				);
			}
		}
		if (!this.#rowsLocked) rows.push(council({ kind: "newCouncilMember" }));
		return rows;
	}

	/** `/council` landing row: a repair action first, then the first editable Council control. */
	initialRowIndex(): number | undefined {
		const rows = this.#host.rows();
		const repair = rows.findIndex(({ row }) => row?.kind === "councilNotice" && row.action !== undefined);
		if (repair >= 0) return repair;
		const first = rows.findIndex(entry => entry.row !== undefined && this.isSelectable(entry));
		return first >= 0 ? first : undefined;
	}

	// ── Assignment ─────────────────────────────────────────────────────────

	/**
	 * Before a role assignment persists: the roster itself is global-only, so a project-scoped model
	 * for a council role silently applies to this repository alone.
	 */
	noteAssignScope(role: string, scope: ModelRoleSelectionScope | undefined): void {
		const source = this.#source;
		this.#statusNotice =
			source !== undefined &&
			scope === "project" &&
			(this.#rosterRoleIds.has(role) || COUNCIL_LEAD_ROLES.includes(role)) &&
			!source.isProjectScopedCouncilRoster()
				? {
						text: `${role} model saved to project scope — the council roster is global, so other repositories keep their own model for this role`,
						tone: "warning",
					}
				: undefined;
	}

	/** Status-row label of the role being assigned: roster members show their Council label. */
	assigningLabel(target: { readonly kind: string; readonly role: string }, fallback: string): string {
		return target.kind === "role" && this.#rosterRoleIds.has(target.role)
			? this.#displayLabel(target.role, true)
			: sanitizeInline(fallback);
	}

	#unassign(role: string): void {
		const settings = this.#host.settings();
		const callbacks = this.#host.callbacks();
		if (settings.modelRoleStorage === "project") {
			const source = settings.getModelRoleSource(role);
			callbacks.onUnassign(role, source === "default" ? undefined : source);
		} else {
			callbacks.onUnassign(role);
		}
		this.#host.refresh();
	}

	#focusIndex(index: number): void {
		this.#host.setRoleIndex(Math.max(0, Math.min(index, Math.max(0, this.#host.rows().length - 1))));
	}

	// ── Roster mutations ───────────────────────────────────────────────────

	/**
	 * The roster exactly as it must be written back to `council.members`: the validated rows plus any
	 * malformed pin a salvaged row still carries.
	 *
	 * Every writer goes through this. A second, ad hoc projection of `#members` is precisely how the
	 * relocation path silently dropped a broken `round` the row editor was preserving. Rows are
	 * always cloned so a caller can never hand a live `#members` object to a callback.
	 */
	#rosterWrite(members: readonly CouncilMemberSetting[] = this.#members): CouncilMemberSetting[] {
		return members.map(member => {
			if (member.round !== undefined || !this.#malformedRounds.has(member.role)) return { ...member };
			// The one place a `round` outside `1 | 2` is produced. It is the malformed value the config
			// still carries, written back verbatim so an unrelated edit cannot silently repair — and so
			// destroy — a pin the user has yet to fix. The setting itself is an unvalidated array, and
			// the next reload re-classifies this row as faulty, so nothing downstream trusts the type.
			return { ...member, round: this.#malformedRounds.get(member.role) } as CouncilMemberSetting;
		});
	}

	/**
	 * Refuse, before anything is persisted, a roster mutation that would run more reviewers in a
	 * configured round than the adjudication grade schema can address. The notice lands on the
	 * status row, so the roster rows and the cursor stay exactly where the user left them.
	 *
	 * A roster loaded from disk can already be over the limit, and the salvage rows are the repair.
	 * Only a mutation that makes an over-limit roster *worse* is refused, so 66 -> 65 -> 64 walks
	 * back down while 64 -> 65 is still turned away.
	 */
	#refusesCap(members: readonly CouncilMemberSetting[], rounds: 1 | 2, mutation: string): boolean {
		const active = countActiveCouncilMembers(members, rounds);
		if (active <= COUNCIL_MAX_ACTIVE_REVIEWERS) return false;
		if (active <= countActiveCouncilMembers(this.#members, this.#rounds)) return false;
		this.#statusNotice = {
			text: `${mutation} refused: ${active} reviewers would run, over the ${COUNCIL_MAX_ACTIVE_REVIEWERS} active-reviewer limit. Disable a reviewer, or pin one past round ${rounds}, first`,
			tone: "error",
		};
		this.#host.requestRender();
		return true;
	}

	/**
	 * Persist a roster edit, then restore focus to the edited member in the rebuilt row list.
	 *
	 * A malformed pin recorded during salvage is written back verbatim unless this very edit
	 * supplied a real round for that role, so an unrelated toggle, reorder, or delete leaves a
	 * broken `round` exactly as the user left it instead of silently repairing it to every round.
	 */
	#persistMembers(members: CouncilMemberSetting[], focusRole?: string): void {
		this.#host.callbacks().onCouncilRosterChange?.(this.#rosterWrite(members));
		this.#host.refresh();
		if (focusRole) {
			const index = this.#host
				.rows()
				.findIndex(({ row }) => row?.kind === "councilRole" && row.member.role === focusRole);
			if (index >= 0) this.#focusIndex(index);
		}
	}

	#toggleMember(role: string): void {
		const member = this.#members.find(candidate => candidate.role === role);
		if (!member) return;
		const members = this.#members.map(candidate =>
			candidate.role === role ? { ...candidate, enabled: !candidate.enabled } : { ...candidate },
		);
		if (this.#refusesCap(members, this.#rounds, `Enabling ${this.#displayLabel(role, true)}`)) return;
		this.#persistMembers(members, role);
	}

	#moveMember(role: string, delta: -1 | 1): void {
		const members = this.#members.map(member => ({ ...member }));
		const index = members.findIndex(member => member.role === role);
		const target = index + delta;
		if (index < 0 || target < 0 || target >= members.length) return;
		[members[index], members[target]] = [members[target], members[index]];
		this.#persistMembers(members, role);
	}

	#removeMember(role: string): void {
		const index = this.#members.findIndex(member => member.role === role);
		if (index < 0) return;
		const nextMembers = this.#members
			.filter(candidate => candidate.role !== role)
			.map(candidate => ({ ...candidate }));
		const nextFocus = nextMembers[Math.min(index, nextMembers.length - 1)]?.role;
		this.#unassign(role);
		this.#persistMembers(nextMembers, nextFocus);
		if (!nextFocus) {
			const addIndex = this.#host.rows().findIndex(({ row }) => row?.kind === "newCouncilMember");
			if (addIndex >= 0) this.#focusIndex(addIndex);
		}
	}

	/**
	 * Create an auto-named roster slot (`councilN`) pinned to `group`. Returns the new role id, or
	 * `undefined` when the active-reviewer cap refuses it.
	 */
	#createMember(group: CouncilRoundGroup): string | undefined {
		const used = new Set(this.#members.map(member => member.role));
		let suffix = 1;
		for (const member of this.#members) {
			const match = /^council(\d+)$/.exec(member.role);
			if (match) suffix = Math.max(suffix, Number(match[1]) + 1);
		}
		while (used.has(`council${suffix}`)) suffix++;
		const role = `council${suffix}`;
		const members = [...this.#members.map(member => ({ ...member })), { role, enabled: true, round: group }];
		if (this.#refusesCap(members, this.#rounds, `Adding ${this.#displayLabel(role, true)}`)) return undefined;
		this.#persistMembers(members, role);
		return role;
	}

	/** Cycle one member through `1 ↔ 2`, bounded by the configured round count. */
	#cycleMemberRound(role: string): void {
		const current = this.#members.find(candidate => candidate.role === role);
		if (!current) return;
		const nextRound: 1 | 2 = current.round === 1 ? 2 : 1;
		const members = this.#members.map(candidate =>
			candidate.role === role
				? { role: candidate.role, enabled: candidate.enabled, round: nextRound }
				: { ...candidate },
		);
		// A pin beyond `council.rounds` is inert, so cycling it back into range is the one round edit
		// that can add an active reviewer.
		if (this.#refusesCap(members, this.#rounds, `Unparking ${this.#displayLabel(role, true)}`)) return;
		this.#persistMembers(members, role);
	}

	/**
	 * Persist a council member's user-facing name in `modelTags`. The durable role
	 * id is never touched, so project-scoped model assignments keep resolving.
	 */
	#setDisplayName(role: string, name: string | undefined): void {
		const index = this.#host.roleIndex();
		this.#host.callbacks().onRoleDisplayNameChange?.(role, name);
		this.#host.refresh();
		this.#focusIndex(index);
	}

	#setRounds(rounds: 1 | 2): void {
		if (rounds === this.#rounds && !this.#roundsInvalid) return;
		// Raising the round count activates every member pinned to the round being opened.
		if (this.#refusesCap(this.#members, rounds, `Setting ${rounds} review round${rounds === 1 ? "" : "s"}`)) return;
		const index = this.#host.roleIndex();
		this.#host.callbacks().onCouncilRoundsChange?.(rounds);
		this.#host.refresh();
		this.#focusIndex(index);
	}

	#toggleAdvisor(scope: CouncilAdvisorScope): void {
		const index = this.#host.roleIndex();
		this.#host.callbacks().onCouncilAdvisorChange?.(scope, !this.#advisor[scope]);
		this.#host.refresh();
		this.#focusIndex(index);
	}

	/**
	 * Relocate a project-scoped roster: write the global destination, confirm it
	 * landed there, and only then drop the project key. A destination write that
	 * does not land leaves the project roster exactly as it was.
	 *
	 * Refused outright when the rows are a lossy salvage: relocation may only ever move a roster
	 * this editor can reproduce faithfully, otherwise the reduced copy would be written to global
	 * and the project key — still holding the entries that were dropped — deleted behind it.
	 */
	async #moveRosterToGlobal(): Promise<void> {
		const source = this.#source;
		const callbacks = this.#host.callbacks();
		const clearProjectRoster = callbacks.onCouncilRosterProjectClear;
		if (!source || !clearProjectRoster) return;
		if (this.#salvageLossy) {
			const projectPath = shortenPath(
				source.getProjectSettingSource("council.members") ?? "the project configuration",
			);
			this.#statusNotice = {
				text: `Roster has entries this editor cannot read; move refused. Fix council.members in ${projectPath} first`,
				tone: "error",
			};
			this.#host.requestRender();
			return;
		}
		// The same serializer the row editor uses: relocating a roster must not be the one write that
		// silently repairs (and so loses) a malformed pin the user still has to fix.
		const members = this.#rosterWrite();
		try {
			callbacks.onCouncilRosterChange?.(members);
		} catch (error) {
			this.#statusNotice = {
				text: `Global roster write failed: ${error instanceof Error ? error.message : String(error)}; project roster kept`,
				tone: "error",
			};
			this.#host.requestRender();
			return;
		}
		const landed = source.getRawSetting("council.members", "global");
		const wroteRoster =
			landed.configured &&
			landed.blockedByParent !== true &&
			Array.isArray(landed.value) &&
			landed.value.length === members.length &&
			landed.value.every(
				(entry, index) =>
					isRecord(entry) && entry.role === members[index]?.role && entry.round === members[index]?.round,
			);
		if (!wroteRoster) {
			this.#statusNotice = { text: "Global roster write did not land; project roster kept", tone: "error" };
			this.#host.requestRender();
			return;
		}
		try {
			await clearProjectRoster();
			this.#statusNotice = { text: "Council roster moved to global config", tone: "warning" };
		} catch (error) {
			this.#statusNotice = {
				text: `Global roster written, but the project key remains: ${error instanceof Error ? error.message : String(error)}`,
				tone: "error",
			};
		}
		this.#host.refresh();
	}

	// ── Input ──────────────────────────────────────────────────────────────

	/**
	 * A Roles-list key, before the hub's own handling: ↑/↓ clear the transient council notice and
	 * stay with the hub; every other key on a Council row is handled here. True when consumed.
	 */
	handleRolesKey(data: string): boolean {
		if (matchesSelectUp(data) || matchesSelectDown(data)) {
			this.#statusNotice = undefined;
			return false;
		}
		const row = this.#host.rows()[this.#host.roleIndex()]?.row;
		if (!row) return false;
		this.#handleRowKey(row, data);
		return true;
	}

	/** Enter/click activation for a Council row. */
	activateRow(row: CouncilRow): void {
		switch (row.kind) {
			case "councilRole":
				if (!this.#rowsLocked) this.#host.startAssign(row.member.role);
				return;
			case "councilLead":
				this.#host.startAssign(row.role);
				return;
			case "councilAdvisor":
				this.#toggleAdvisor(row.scope);
				return;
			case "councilRounds":
				if (!this.#rowsLocked) this.#setRounds(row.rounds === 1 ? 2 : 1);
				return;
			case "councilNotice":
				if (row.action === "moveToGlobal") void this.#moveRosterToGlobal();
				return;
			case "newCouncilMember": {
				// Every round a new reviewer can be pinned to is a configured one, so it always joins the
				// active set. Refuse before the round chooser rather than after it.
				const prospective = [...this.#members, { role: "", enabled: true }];
				if (this.#refusesCap(prospective, this.#rounds, "Adding a reviewer")) return;
				this.#openRoundStrip();
				return;
			}
			case "sectionHeader":
			case "councilRoundHeader":
				return;
		}
	}

	/** Keys of a Council row, each mapped onto the {@link #runRowVerb} command the action bar also runs. */
	#handleRowKey(row: CouncilRow, data: string): void {
		if (matchesKey(data, "enter") || matchesKey(data, "return") || data === "\n") {
			this.#runRowVerb(row, "activate");
			return;
		}
		if (matchesKey(data, "space") && this.#runRowVerb(row, "toggle")) return;
		if (matchesKey(data, "delete") && this.#runRowVerb(row, "remove")) return;
		if (matchesKey(data, "backspace") || matchesKey(data, "delete")) return;
		// Reordering: [ / shift+↑ moves the member earlier, ] / shift+↓ later; on the rounds row they pick 1 or 2.
		const printable = extractPrintableText(data);
		const earlier = matchesKey(data, "shift+up") || printable === "[";
		const later = matchesKey(data, "shift+down") || printable === "]";
		if (earlier || later) {
			this.#runRowVerb(row, earlier ? "earlier" : "later");
			return;
		}
		if (printable === " ") {
			// A bare printable space toggles members and advisors only, never the rounds track.
			if (row.kind !== "councilRounds") this.#runRowVerb(row, "toggle");
			return;
		}
		if (printable === "x") {
			this.#runRowVerb(row, "unassign");
			return;
		}
		if (printable === "r" && this.#runRowVerb(row, "round")) return;
		if (printable === "n") this.#runRowVerb(row, "rename");
	}

	/**
	 * One Council row command; keys and the native action bar both run it. False when `verb` does
	 * nothing on `row`, so a key can fall through exactly as it did before the action bar existed.
	 */
	#runRowVerb(row: CouncilRow, verb: CouncilRowVerb): boolean {
		// A project-scoped roster renders read-only: every roster edit writes the global key, which is
		// not the file the refusal is about. Lead rows write `modelRoles` and advisor rows write
		// `council.advisor.*`, so neither is locked by a misplaced roster.
		const memberRole = row.kind === "councilRole" && !this.#rowsLocked ? row.member.role : undefined;
		const roundsRow = row.kind === "councilRounds" && !this.#rowsLocked ? row : undefined;
		const leadRole = row.kind === "councilLead" ? row.role : undefined;
		const advisorScope = row.kind === "councilAdvisor" ? row.scope : undefined;
		switch (verb) {
			case "activate":
				this.activateRow(row);
				return true;
			case "toggle":
				if (advisorScope) this.#toggleAdvisor(advisorScope);
				else if (roundsRow) this.#setRounds(roundsRow.rounds === 1 ? 2 : 1);
				else if (memberRole) this.#toggleMember(memberRole);
				return advisorScope !== undefined || roundsRow !== undefined || memberRole !== undefined;
			case "remove":
				if (memberRole) this.#removeMember(memberRole);
				return memberRole !== undefined;
			case "earlier":
			case "later":
				if (memberRole) this.#moveMember(memberRole, verb === "earlier" ? -1 : 1);
				else if (roundsRow) this.#setRounds(verb === "earlier" ? 1 : 2);
				return true;
			case "unassign": {
				const role = leadRole ?? memberRole;
				if (role) this.#unassign(role);
				return true;
			}
			case "round":
				if (memberRole) this.#cycleMemberRound(memberRole);
				return memberRole !== undefined;
			case "rename": {
				// A lead rename writes `modelTags[role].name` only: `adjudicator` is reserved as a roster
				// id, and the durable role id — which `modelRoles` and every refusal remedy name — is never
				// touched, exactly as for a reviewer row.
				const role = leadRole ?? memberRole;
				if (role) this.#openDisplayNameStrip(role);
				else if (row.kind === "newCouncilMember") this.activateRow(row);
				return true;
			}
		}
	}

	// ── Strips ─────────────────────────────────────────────────────────────

	/**
	 * First step of "+ Add reviewer…": choose the round, so the new row lands in the group the user
	 * meant. Escape aborts the whole add rather than falling back.
	 */
	#openRoundStrip(): void {
		const chips: RoundChip[] = [
			{ label: "round 1", styled: theme.fg("accent", "round 1"), action: "councilRound", round: 1 },
			{ label: "round 2", styled: theme.fg("muted", "round 2"), action: "councilRound", round: 2 },
		];
		this.#strip = { kind: "round", chips, index: 0 };
	}

	/** Footer input renaming a council role; prefilled so an edit reads as a rename, not a blank prompt. */
	#openDisplayNameStrip(role: string): void {
		const input = new Input();
		input.setValue(this.#displayLabel(role, true));
		this.#strip = { kind: "displayName", role, input };
	}

	#closeStrip(): void {
		this.#strip = null;
		this.#host.frame().chipRanges = [];
	}

	/** The round chooser creates the reviewer in the chosen round and opens model assignment. */
	#activateRoundChip(): void {
		const strip = this.#strip;
		if (strip?.kind !== "round") return;
		const chip = strip.chips[strip.index];
		if (!chip) return;
		this.#closeStrip();
		const role = this.#createMember(chip.round);
		if (role) this.#host.startAssign(role);
	}

	/** Why `name` cannot be a display name; undefined when it can (empty restores the role id). */
	#displayNameError(name: string): string | undefined {
		if (name.length === 0) return undefined;
		if (name.length > COUNCIL_DISPLAY_NAME_MAX_LENGTH) return `At most ${COUNCIL_DISPLAY_NAME_MAX_LENGTH} characters`;
		return COUNCIL_DISPLAY_NAME_PATTERN.test(name)
			? undefined
			: "Start with a letter; letters, digits, -, _ and single spaces";
	}

	/** Validate and commit the display name; invalid input keeps the strip open. */
	#submitDisplayName(): void {
		const strip = this.#strip;
		if (strip?.kind !== "displayName") return;
		const name = strip.input.getValue().trim();
		if (this.#displayNameError(name) !== undefined) return;
		this.#closeStrip();
		this.#setDisplayName(strip.role, name.length > 0 ? name : undefined);
	}

	/** Route a key to an open Council strip; false when none is open. */
	handleStripInput(data: string): boolean {
		const strip = this.#strip;
		if (!strip) return false;
		if (matchesSelectCancel(data)) {
			this.#closeStrip();
			return true;
		}
		const enter = matchesKey(data, "enter") || matchesKey(data, "return") || data === "\n";
		if (strip.kind === "displayName") {
			if (enter) this.#submitDisplayName();
			else strip.input.handleInput(data);
			return true;
		}
		if (moveStripSelection(strip, data)) return true;
		if (enter) this.#activateRoundChip();
		return true;
	}

	/** Footer click while a Council strip is open; false when none is open. */
	clickFooter(leftClick: boolean, column: number): boolean {
		const strip = this.#strip;
		if (!strip) return false;
		if (leftClick && strip.kind === "round" && this.#host.frame().selectChipAt(strip, column)) {
			this.#activateRoundChip();
		}
		return true;
	}

	/** Footer hint and strip renderer while a Council strip is open. */
	footerStrip(width: number): { hint: string; render: () => string } | undefined {
		const strip = this.#strip;
		if (!strip) return undefined;
		if (strip.kind === "displayName") {
			return {
				hint: "Enter rename · empty restores the role id · Esc cancel",
				render: () => {
					const prompt = "Display name:";
					const inputWidth = Math.max(8, Math.min(32, width - visibleWidth(prompt) - 24));
					const inputLine = strip.input.render(inputWidth)[0] ?? "";
					const hint = "(display name only; the role id never changes)";
					return truncateToWidth(`${theme.fg("accent", prompt)} ${inputLine} ${theme.fg("dim", hint)}`, width);
				},
			};
		}
		return {
			hint: "←/→ choose round · Enter name the reviewer · Esc cancel",
			// Nothing is being assigned yet, so the prefix names the step, not a model.
			render: () =>
				this.#host
					.frame()
					.renderChips(width, `${theme.fg("accent", "new reviewer")}${theme.fg("dim", " · round →")} `, strip),
		};
	}

	// ── Status and footer text ─────────────────────────────────────────────

	/** A council notice reports a durable write the user cannot otherwise see, so it outranks the status row. */
	statusNotice(width: number): string | undefined {
		const notice = this.#statusNotice;
		return notice ? truncateToWidth(theme.fg(notice.tone, ` ${sanitizeInline(notice.text)}`), width) : undefined;
	}

	/** {@link statusNotice} for native surfaces (picker subtitle, list status row): one sanitized, toned span. */
	nativeStatusNotice(): TspSpan[] | undefined {
		const notice = this.#statusNotice;
		return notice ? [span(sanitizeInline(notice.text), notice.tone)] : undefined;
	}

	/** A pointer select of Roles row `index`: moving to another row clears the notice, as ↑/↓ do. */
	noteRowSelect(index: number): void {
		if (index !== this.#host.roleIndex()) this.#statusNotice = undefined;
	}

	/** Roles-view status text for a Council row, by default the selected one. */
	rolesStatusText(row: CouncilRow | undefined = this.#host.rows()[this.#host.roleIndex()]?.row): string | undefined {
		if (!row) return undefined;
		if (row.kind === "councilNotice") {
			return row.action === "moveToGlobal"
				? "Council roster — Enter rewrites the roster to global config, then drops the project key"
				: "Council roster — this row explains what to fix; it changes nothing";
		}
		if (row.kind === "councilLead") {
			return "Council adjudicator — assign a model to delegate judging, or clear it to adjudicate in this session";
		}
		if (row.kind === "councilAdvisor")
			return "Council advisors — an advisor watches that role's turns and is billed to it";
		if (this.#rowsLocked) return "Council roster — read-only until the roster moves to global config";
		if (row.kind === "councilRounds") return "Council roster — Enter toggles review rounds";
		return "Council roster — Enter assigns models; r sets the round; disabled slots remain configured";
	}

	/** Footer hint for the selected Council row; undefined for other rows and presentation-only headers. */
	rowHint(): string | undefined {
		const row = this.#host.rows()[this.#host.roleIndex()]?.row;
		switch (row?.kind) {
			case "councilNotice":
				return row.action === "moveToGlobal"
					? "↑/↓ rows · Enter move roster to global config · ← providers"
					: "↑/↓ rows · Council configuration needs fixing · ← providers";
			case "councilLead":
				return "↑/↓ rows · Enter model · n rename · x clear to the default · ← providers";
			case "councilAdvisor":
				return "↑/↓ rows · Enter/Space toggle the advisor for this role · ← providers";
			case "councilRole":
				return this.#rowsLocked
					? "↑/↓ rows · Read-only until the roster moves to global config · ← providers"
					: "↑/↓ rows · Enter model · Space toggle · r round · [/] reorder · n rename · x unassign · Del remove";
			case "councilRounds":
				return this.#rowsLocked
					? "↑/↓ rows · Read-only until the roster moves to global config · ← providers"
					: "↑/↓ rows · Enter/Space toggle · [/] set 1 or 2 rounds · ← providers";
			case "newCouncilMember":
				return "↑/↓ rows · Enter name + add reviewer · ← providers";
			default:
				return undefined;
		}
	}

	// ── Native (TSP) ───────────────────────────────────────────────────────

	/** The roster snapshot the native builders read (model-hub-native.fork.ts). */
	#nativeView(roles: RoleAssignments, cycleOrder: readonly string[] = []): CouncilNativeView {
		return {
			roles,
			cycleOrder,
			rounds: this.#rounds,
			rowsLocked: this.#rowsLocked,
			members: this.#members,
			label: role => this.#displayLabel(role, true),
			memberRounds: member => councilMemberRounds(member, this.#rounds),
			provenance: role => {
				const assignment = roles[role];
				if (!assignment || assignment.autoSelected) return undefined;
				const source = this.#host.settings().getModelRoleSource(role);
				return source === "default" ? undefined : source;
			},
			statusText: row => this.rolesStatusText(row),
			sanitize: sanitizeInline,
		};
	}

	/** Append the picker item of a Council row (`id` is its {@link councilRowKey}); header rows add none. */
	pushPickerItem(
		items: TspPickerItem[],
		row: CouncilRow,
		id: string,
		roles: RoleAssignments,
		cycleOrder: readonly string[],
	): void {
		const item = councilPickerItem(row, id, this.#nativeView(roles, cycleOrder));
		if (item) items.push(item);
	}

	/**
	 * One step of the hub's picker `order` walk. Council headers become their own group heads, the
	 * separator above the section yields to the Council head, and the separator below it reopens
	 * `Model fallback chains` through the hub's `open`. False leaves the row to the hub.
	 */
	pickerOrderRow(
		index: number,
		order: (string | TspPickerGroup)[],
		open: (group: string, label: string) => void,
	): boolean {
		const rows = this.#host.rows();
		const entry = rows[index];
		if (entry?.kind === "separator") {
			if (rows[index + 1]?.row?.kind === "sectionHeader") return true;
			if (rows[index - 1]?.row === undefined) return false;
			open("chains", "Model fallback chains");
			return true;
		}
		const row = entry?.row;
		if (!row) return false;
		order.push(councilGroupHead(row, this.#nativeView({})) ?? councilRowKey(row));
		return true;
	}

	/**
	 * Correction to the hub's unfiltered picker `total`: the council roles it counts as generic roles
	 * (with their fallback entries) are listed in the Council section instead, as one item per
	 * selectable Council row.
	 */
	pickerTotalAdjust(visibleRoles: string[], chains: Readonly<Record<string, readonly string[]>>): number {
		if (!this.#source) return 0;
		const generic = new Set(this.genericRoles(visibleRoles));
		let adjust = 0;
		for (const role of visibleRoles) if (!generic.has(role)) adjust -= 1 + (chains[role]?.length ?? 0);
		for (const { row } of this.#host.rows()) {
			if (row && row.kind !== "sectionHeader" && row.kind !== "councilRoundHeader") adjust++;
		}
		return adjust;
	}

	/** Native preview of a Council row; `modelPreview` is the hub's model fact sheet. */
	describePreview(
		row: CouncilRow,
		roles: RoleAssignments,
		modelPreview: (model: Model) => readonly NativeChild[],
	): NativeChild[] {
		return councilPreview(row, this.#nativeView(roles), modelPreview);
	}

	/** A Council row of the non-picker native Roles list. */
	describeListRow(row: CouncilRow, key: string, roles: RoleAssignments, cycleOrder: readonly string[]): NativeNode {
		return councilListRow(row, key, this.#nativeView(roles, cycleOrder));
	}

	/**
	 * Picker prop overrides for the Roles view: an open Council strip takes the strip, focus, and
	 * action bar; otherwise a selected Council row swaps the role actions for its own.
	 */
	pickerProps(
		entry: RolesRowLike | undefined,
		hubStripOpen: boolean,
		roles: RoleAssignments,
	): Pick<TspPickerProps, "actions" | "strip" | "focus"> {
		const strip = this.#strip;
		if (strip) return { strip: this.#pickerStrip(strip), focus: "strip", actions: this.#stripActions(strip) };
		const row = entry?.row;
		if (!row || hubStripOpen) return {};
		return { actions: [...councilRowActions(row, this.#nativeView(roles)), CLOSE_ACTION] };
	}

	#pickerStrip(strip: CouncilStrip): NonNullable<TspPickerProps["strip"]> {
		if (strip.kind === "displayName") {
			return {
				label: [
					span("Display name ", "muted"),
					span(strip.input.getValue(), "mono"),
					span("▏", "accent"),
					span("  display name only; the role id never changes", "dim"),
				],
				items: [],
			};
		}
		return {
			label: [span("New reviewer", "muted"), span(" · round", "dim")],
			items: strip.chips.map((chip, index) => ({ id: String(index), label: chip.label })),
			selected: String(strip.index),
		};
	}

	#stripActions(strip: CouncilStrip): TspPickerAction[] {
		const cancel: TspPickerAction = { ...CLOSE_ACTION, label: "Cancel" };
		if (strip.kind === "displayName") {
			const error = this.#displayNameError(strip.input.getValue().trim());
			return [
				pickerAction(
					"council:rename",
					"Rename",
					"enter",
					error ? { primary: true, disabled: error } : { primary: true },
				),
				cancel,
			];
		}
		return [pickerAction("council:stripApply", "Add reviewer", "enter", { primary: true }), cancel];
	}

	/**
	 * Picker events while a Council strip is open: it owns the sheet as it owns the keyboard, so rows
	 * and scopes stay put and `close` (Esc, backdrop) cancels the strip rather than the hub. False
	 * when no Council strip is open.
	 */
	handleStripPickerEvent(event: PickerEvent): boolean {
		const strip = this.#strip;
		if (!strip) return false;
		if (event.kind !== "action") return true;
		switch (event.act) {
			case CLOSE_ACTION.id:
			case "cancel":
				this.#closeStrip();
				break;
			case "council:rename":
				this.#submitDisplayName();
				break;
			case "council:stripApply":
				this.#activateRoundChip();
				break;
			case "strip":
				this.selectStripChip(event.value ?? "");
				break;
		}
		return true;
	}

	/** A Council action-bar button (`council:<verb>`) on the selected row, on the path of its key. */
	runPickerAction(act: string): void {
		const row = this.#host.rows()[this.#host.roleIndex()]?.row;
		const verb = councilActionVerb(act);
		if (row && verb) this.#runRowVerb(row, verb);
	}

	/** A role command that reached a Council row (a stale role action bar): only the shared verbs run. */
	runRolesAction(action: string, row: CouncilRow): void {
		const verb: CouncilRowVerb | undefined =
			action === "pick"
				? "activate"
				: action === "clear"
					? "unassign"
					: action === "earlier" || action === "later"
						? action
						: undefined;
		if (verb) this.#runRowVerb(row, verb);
	}

	/** Pick and apply a round chip by its index id (native strip click). */
	selectStripChip(item: string): void {
		const strip = this.#strip;
		const index = Number(item);
		if (strip?.kind !== "round" || !Number.isInteger(index) || !strip.chips[index]) return;
		strip.index = index;
		this.#activateRoundChip();
	}

	/** The open Council strip for the non-picker native footer. */
	describeStrip(): NativeNode | undefined {
		const strip = this.#strip;
		if (!strip) return undefined;
		if (strip.kind === "displayName") {
			return node(
				"row",
				{ gap: "sm", align: "center" },
				[
					text([span("Display name:", "accent")]),
					col([strip.input], { grow: 1 }),
					text([span("(display name only; the role id never changes)", "dim")]),
				],
				"councilName",
			);
		}
		return node(
			"row",
			{ gap: "sm", align: "center" },
			[
				text([span("new reviewer", "accent"), span(" · round →", "dim")]),
				node(
					"tabs",
					{
						items: strip.chips.map((chip, index) => ({ id: String(index), label: chip.label })),
						active: String(strip.index),
						actions: { click: "activate" },
					},
					undefined,
					"councilStrip",
				),
			],
			"councilChips",
		);
	}

	/** Native footer hints while a Council strip is open. */
	nativeStripHints(): NativeHint[] | undefined {
		const strip = this.#strip;
		if (!strip) return undefined;
		const cancel = actionHint("tui.select.cancel", "cancel");
		const hints: (NativeHint | undefined)[] =
			strip.kind === "displayName"
				? [{ keys: ["enter"], label: "rename" }, { keys: [], label: "empty restores the role id" }, cancel]
				: [
						{ keys: ["left", "right"], label: "choose round" },
						{ keys: ["enter"], label: "name the reviewer" },
						cancel,
					];
		return hints.filter((hint): hint is NativeHint => hint !== undefined);
	}

	/** Native footer hints for the selected Council row; undefined on any other row. */
	nativeRowHints(): NativeHint[] | undefined {
		const row = this.#host.rows()[this.#host.roleIndex()]?.row;
		return row ? councilRowHints(row, this.#rowsLocked) : undefined;
	}

	// ── Rendering ──────────────────────────────────────────────────────────

	#displayLabel(role: string, council: boolean): string {
		const settings = this.#host.settings();
		const info = settings.getRoleInfo(role);
		const source = this.#source;
		const modelTags = source?.modelTags ?? {};
		// The Model Hub is the one Council surface that honours a configured `modelTags` name: it is
		// where that name is authored. With no name and no built-in tag the row falls back to the same
		// stable label every other Council surface shows — `Reviewer N`, `Adjudicator`, or a
		// custom (possibly salvaged) id humanized from its own words. Redundant or conflicting
		// "Reviewer <N>" custom display names are ignored so slot numbering stays honest.
		if (
			source &&
			council &&
			(!Object.hasOwn(modelTags, role) || (info.name && /^Reviewer\s+\d+$/i.test(info.name))) &&
			!info.tag
		) {
			return sanitizeInline(source.councilRoleLabel(role));
		}
		return sanitizeInline(info.tag ?? info.name ?? role);
	}

	/**
	 * A council lead or roster row: like a generic role row, but an unassigned slot reads
	 * `unassigned` (or the lead's documented fallback) instead of auto-selection.
	 */
	#renderRoleRow(
		role: string,
		ctx: CouncilRowContext,
		options: { enabled?: boolean; unassignedText?: string; fault?: string },
	): string {
		const info = this.#host.settings().getRoleInfo(role);
		const assignment = ctx.roles[role];
		const cleanLabel = padLabel(this.#displayLabel(role, true), ctx.labelWidth);
		let dot: string;
		let label: string;
		let value: string;
		let effort = "";
		if (assignment && !assignment.autoSelected) {
			dot = theme.fg(info.color ?? "muted", theme.status.enabled);
			label = theme.fg(info.color ?? "muted", cleanLabel);
			const provider = sanitizeInline(assignment.model.provider);
			const modelId = sanitizeInline(assignment.model.id);
			value = `${theme.fg("dim", `${provider}/`)}${ctx.selected ? theme.fg("accent", modelId) : modelId}`;
			const glyph = thinkingLevelGlyph(assignment.thinkingLevel, theme);
			const effortLabel = sanitizeInline(getConfiguredThinkingLevelMetadata(assignment.thinkingLevel).label);
			if (assignment.thinkingLevel !== ThinkingLevel.Inherit) {
				effort = theme.fg("dim", glyph ? `${glyph} ${effortLabel}` : effortLabel);
			}
		} else {
			dot = theme.fg("dim", theme.status.shadowed);
			label = theme.fg("dim", cleanLabel);
			// A lead with a documented fallback is configured, not broken, so it never reads `unassigned`.
			value = theme.fg("dim", options.unassignedText ?? "unassigned");
		}
		const cycleIndex = ctx.cycleOrder.indexOf(role);
		const cycleBadge = cycleIndex >= 0 ? theme.fg("accent", `${theme.icon.loop} ${cycleIndex + 1}`) : "";
		const rosterBadge =
			options.enabled === undefined
				? ""
				: options.enabled
					? `${theme.fg("success", "[on]")} `
					: `${theme.fg("dim", "[off]")} `;
		const right = [effort, this.provenance(role, assignment), cycleBadge].filter(part => part.length > 0).join("  ");
		const faultSuffix = options.fault ? ` ${theme.fg("warning", options.fault)}` : "";
		let line = ` ${ctx.cursor} ${rosterBadge}${dot} ${label}  ${value}${faultSuffix}`;
		const rightWidth = visibleWidth(right);
		const lineWidth = visibleWidth(line);
		if (rightWidth > 0 && lineWidth + rightWidth + 2 <= ctx.width) {
			line = `${line}${" ".repeat(ctx.width - lineWidth - rightWidth - 1)}${right}`;
		}
		return this.#host.finishRow(line, ctx.width, ctx.hovered);
	}

	/** One rendered line of the Roles view for a Council row. */
	renderRow(row: CouncilRow, ctx: CouncilRowContext): string {
		const { cursor, selected, hovered, width, labelWidth } = ctx;
		switch (row.kind) {
			case "sectionHeader": {
				const label = theme.bold(theme.fg("accent", sanitizeInline(row.label)));
				const meta = row.segments
					.map(segment => theme.fg(segment.tone, sanitizeInline(segment.text)))
					.join(theme.fg("dim", " · "));
				return truncateToWidth(`   ${label}  ${meta}`, width);
			}
			case "councilRoundHeader": {
				const label = row.group === 1 ? "Round 1" : "Round 2";
				const suffix = row.inactive
					? theme.fg("dim", " · inactive")
					: row.empty
						? theme.fg("warning", " · no reviewer assigned; a council run will refuse")
						: "";
				return truncateToWidth(`     ${theme.fg("dim", label)}${suffix}`, width);
			}
			case "councilAdvisor": {
				const padded = padLabel(row.label, labelWidth);
				const choices = choiceTrack([true, false], row.enabled, value => (value ? "on" : "off"));
				return this.#host.finishRow(
					` ${cursor} ${theme.fg("dim", theme.status.enabled)} ${theme.fg(selected ? "accent" : "muted", padded)}  ${choices}`,
					width,
					hovered,
				);
			}
			case "councilNotice": {
				// A configuration fault stays coloured whether or not the cursor is on
				// it; only the action row brightens to read as activatable.
				const tone = row.action !== undefined && selected ? "accent" : row.severity;
				const prefix = row.action !== undefined ? "Enter: " : "";
				return this.#host.finishRow(
					` ${cursor} ${theme.fg(tone, `${prefix}${sanitizeInline(row.text)}`)}`,
					width,
					hovered,
				);
			}
			case "councilRounds": {
				const padded = padLabel("Rounds", labelWidth);
				const choices = choiceTrack([1, 2], row.rounds, String);
				const suffix = row.invalid ? ` ${theme.fg("warning", "invalid council.rounds; using 1")}` : "";
				return this.#host.finishRow(
					` ${cursor} ${theme.fg("dim", theme.status.enabled)} ${theme.fg(selected ? "accent" : "muted", padded)}  ${choices}${suffix}`,
					width,
					hovered,
				);
			}
			case "newCouncilMember":
				return this.#host.finishRow(
					` ${cursor} ${theme.fg(selected ? "accent" : "dim", "+ Add reviewer…")}`,
					width,
					hovered,
				);
			case "councilLead":
				return this.#renderRoleRow(row.role, ctx, { unassignedText: row.fallbackText });
			case "councilRole":
				return this.#renderRoleRow(row.member.role, ctx, {
					enabled: row.member.enabled,
					fault: row.roundFault ? "invalid round; fix it or press r" : undefined,
				});
		}
	}
}
