import { isRecord } from "@oh-my-pi/pi-utils";
import { type ExplicitModelRoleLookup, resolveExplicitModelPatterns } from "../config/model-resolver.fork";
import type { Settings } from "../config/settings";
import {
	cfgCouncilAdvisorAdjudicator,
	cfgCouncilAdvisorReviewers,
	cfgCouncilMembers,
	cfgCouncilRounds,
} from "./settings";

export type { CouncilMemberSetting } from "./settings";
export const COUNCIL_ROLE_ID_MAX_LENGTH = 64;
/** Grammar for council roster role identifiers. */
export const COUNCIL_ROLE_ID = /^[a-z][a-z0-9]{0,63}$/;

/**
 * Reserved roster id. The live Main session is every run's planner, and `planner` names that phase
 * across the manifest, stats, and pane, so a roster slot may not claim it. Never resolved as a
 * model role.
 */
export const COUNCIL_PLANNER_ROLE = "planner";
/** Model role driving a delegated council adjudicator. Reserved: it is a lead, never a roster slot. */
export const COUNCIL_ADJUDICATOR_ROLE = "adjudicator";
/**
 * Model role a live advisor resolves through. Reserved: a roster slot with this id would collide
 * with the built-in `modelRoles.advisor` lookup when council resolves the slot's selector chain.
 */
export const COUNCIL_ADVISOR_ROLE = "advisor";
/** The reserved lead roles with a Model Hub row, in presentation order. */
export const COUNCIL_LEAD_ROLES: readonly string[] = [COUNCIL_ADJUDICATOR_ROLE];

/** Per-role advisor opt-in. Each flag attaches a live advisor to that council role's own turns. */
export interface CouncilAdvisorConfig {
	reviewers: boolean;
	/** Applies to a delegated adjudicator only; a Main-mode adjudicator follows `advisor.enabled`. */
	adjudicator: boolean;
}

export interface CouncilMember {
	role: string;
	enabled: boolean;
	/** Zero-based position in the configured roster. */
	order: number;
	/** Pinned review round; omitted means every configured round. */
	round?: 1 | 2;
}

export interface CouncilConfig {
	members: CouncilMember[];
	rounds: 1 | 2;
	advisor: CouncilAdvisorConfig;
}

export class CouncilConfigError extends Error {
	constructor(
		readonly settingPath: string,
		message: string,
	) {
		super(message);
		this.name = "CouncilConfigError";
	}
}

/** Repair example shared by every `council.members` shape refusal. */
const COUNCIL_MEMBER_EXAMPLE = "{ role: council1, enabled: true, round: 1 }";
const COUNCIL_MEMBER_SHAPE = "{ role: string, enabled: boolean, round?: 1 | 2 }";

function parseMember(globalPath: string, value: unknown, index: number): CouncilMember {
	const settingPath = `council.members[${index}]`;
	const shapeError = (): CouncilConfigError =>
		new CouncilConfigError(
			settingPath,
			`${settingPath}: expected ${COUNCIL_MEMBER_SHAPE}, got ${typeof value}. Edit council.members in ${globalPath}; each entry looks like ${COUNCIL_MEMBER_EXAMPLE}.`,
		);
	if (!isRecord(value)) throw shapeError();
	const keys = Object.keys(value);
	if (
		!Object.hasOwn(value, "role") ||
		!Object.hasOwn(value, "enabled") ||
		keys.some(key => key !== "role" && key !== "enabled" && key !== "round") ||
		typeof value.enabled !== "boolean"
	) {
		throw shapeError();
	}
	if (typeof value.role !== "string") throw shapeError();
	if (!COUNCIL_ROLE_ID.test(value.role)) {
		throw new CouncilConfigError(
			`${settingPath}.role`,
			`${settingPath}.role: ${JSON.stringify(value.role)} must match /^[a-z][a-z0-9]{0,63}$/: a lowercase letter first, then lowercase letters and digits, at most ${COUNCIL_ROLE_ID_MAX_LENGTH} characters.`,
		);
	}
	if (COUNCIL_LEAD_ROLES.includes(value.role)) {
		throw new CouncilConfigError(
			`${settingPath}.role`,
			`${settingPath}.role: '${value.role}' is reserved for the council ${value.role} lead and cannot be a roster member. Rename this member in ${globalPath}; assign the lead through modelRoles.${value.role}.`,
		);
	}
	if (value.role === COUNCIL_PLANNER_ROLE) {
		throw new CouncilConfigError(
			`${settingPath}.role`,
			`${settingPath}.role: '${value.role}' is reserved for the council's planning phase, which your main session runs, and cannot be a roster member. Rename this member in ${globalPath}.`,
		);
	}
	if (value.role === COUNCIL_ADVISOR_ROLE) {
		throw new CouncilConfigError(
			`${settingPath}.role`,
			`${settingPath}.role: '${value.role}' is reserved for the built-in advisor model role and cannot be a roster member. Rename this member in ${globalPath}.`,
		);
	}
	let round: 1 | 2 | undefined;
	if (Object.hasOwn(value, "round")) {
		if (value.round !== 1 && value.round !== 2) {
			throw new CouncilConfigError(
				`${settingPath}.round`,
				`${settingPath}.round: expected 1 or 2, got ${String(value.round)}. Omit it to run this reviewer in every configured round.`,
			);
		}
		round = value.round;
	}
	return { role: value.role, enabled: value.enabled, order: index, ...(round === undefined ? {} : { round }) };
}

/** Ceiling on configured review rounds. Shared by config parsing and the durable artifact grammar. */
export const COUNCIL_MAX_ROUNDS = 2;

/**
 * Rounds a member actually serves. An omitted `round` means every configured round — today's exact
 * behaviour — and a round pinned above `configuredRounds` yields the empty array, the single
 * canonical encoding of *inert*: parked configuration that never runs and is never clamped
 * elsewhere.
 *
 * All real callers parse `configuredRounds` through `parseCouncilConfig`, which already refuses
 * anything outside `1 | 2`; the guard here is defense-in-depth for the exported "single authority"
 * against out-of-contract inputs.
 */
export function councilMemberRounds(member: Pick<CouncilMember, "round">, configuredRounds: number): number[] {
	if (!Number.isSafeInteger(configuredRounds) || configuredRounds < 1 || configuredRounds > COUNCIL_MAX_ROUNDS) {
		throw new CouncilConfigError(
			"council.rounds",
			`council.rounds: expected 1 or ${COUNCIL_MAX_ROUNDS}, got ${String(configuredRounds)}`,
		);
	}
	if (
		member.round !== undefined &&
		(!Number.isSafeInteger(member.round) || member.round < 1 || member.round > COUNCIL_MAX_ROUNDS)
	) {
		throw new CouncilConfigError(
			"council.members",
			`council.members: round pin ${String(member.round)} is not a valid 1 | 2 pin`,
		);
	}
	if (member.round === undefined) {
		return Array.from({ length: Math.max(0, configuredRounds) }, (_unused, index) => index + 1);
	}
	return member.round <= configuredRounds ? [member.round] : [];
}

/**
 * Roster members that actually serve `round`, in roster order. The single definition shared by
 * manifest validation and every consumer that filters a resolved roster by round.
 */
export function councilRoundMembers<T extends { rounds: readonly number[]; enabled?: boolean }>(
	roster: readonly T[],
	round: number,
): readonly T[] {
	if (!Number.isSafeInteger(round) || round < 1) {
		throw new CouncilConfigError(
			"council.rounds",
			`council.rounds: expected a positive round number, got ${String(round)}`,
		);
	}
	return roster.filter(member => member.enabled !== false && member.rounds.includes(round));
}

/**
 * Ceiling on reviewers that actually run in a configured round.
 *
 * This is a *representability* limit, not a fan-out limit: the adjudication grade schema addresses
 * each reviewer by a 1-based `slot`, and `COUNCIL_REVIEWER_GRADE_SCHEMA.properties.slot.maximum` is
 * this same constant, so a 65th active reviewer could be launched and billed but never graded.
 * Simultaneous execution stays governed by `task.maxConcurrency` and provider request limits.
 *
 * Disabled members, and enabled members pinned above `council.rounds`, are parked configuration:
 * they never run, never reach the manifest roster, and are therefore unlimited.
 */
export const COUNCIL_MAX_ACTIVE_REVIEWERS = 64;

/**
 * How many roster members would actually run under `configuredRounds`. The single definition shared
 * by strict config parsing, preflight, resume eligibility, and the Model Hub roster editor.
 */
export function countActiveCouncilMembers(
	members: readonly Pick<CouncilMember, "enabled" | "round">[],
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

export type CouncilMemberSelectorResolution =
	| { kind: "unassigned" }
	| {
			kind: "invalid";
			selectorCount: number;
			/** `wrong-type`: the configured value is neither a selector string nor a string[]. `zero-or-ambiguous`: a well-formed value that resolves to not exactly one model. */
			reason: "wrong-type" | "zero-or-ambiguous";
	  }
	| { kind: "resolved"; selector: string };

/**
 * Resolve only an explicitly configured Council selector chain, for a roster slot or for the
 * reserved `adjudicator` lead. Built-in role priorities are intentionally excluded: a council
 * assignment is always an explicit pin, never a role default.
 */
export function resolveCouncilMemberSelector(settings: Settings, role: string): CouncilMemberSelectorResolution {
	const rawModelRoles = settings.getRawSetting("modelRoles");
	if (!rawModelRoles.configured || !isRecord(rawModelRoles.value) || !Object.hasOwn(rawModelRoles.value, role)) {
		return { kind: "unassigned" };
	}
	const modelRoles = rawModelRoles.value;
	const roleLookup: ExplicitModelRoleLookup = {
		getModelRole(candidate) {
			const value = modelRoles[candidate];
			return typeof value === "string" ? value : undefined;
		},
		getModelRolePatterns(candidate) {
			if (!Object.hasOwn(modelRoles, candidate)) return undefined;
			const value = modelRoles[candidate];
			if (typeof value === "string") return value;
			if (Array.isArray(value) && value.every(pattern => typeof pattern === "string")) return value;
			return [];
		},
	};
	const value = modelRoles[role];
	// A runtime `null` tombstone (a loadout pinning the role unassigned) hides lower layers.
	if (value === null) return { kind: "unassigned" };
	const wellFormed =
		typeof value === "string" || (Array.isArray(value) && value.every(pattern => typeof pattern === "string"));
	if (!wellFormed) return { kind: "invalid", selectorCount: 0, reason: "wrong-type" };
	const selectors = resolveExplicitModelPatterns(value, roleLookup);
	return selectors.length === 1
		? { kind: "resolved", selector: selectors[0] }
		: { kind: "invalid", selectorCount: selectors.length, reason: "zero-or-ambiguous" };
}

function parseAdvisorFlag(settings: Settings, key: "reviewers" | "adjudicator"): boolean {
	const settingPath = `council.advisor.${key}` as const;
	const raw = settings.getRawSetting(settingPath);
	const value = raw.configured
		? raw.value
		: key === "reviewers"
			? cfgCouncilAdvisorReviewers.get(settings)
			: cfgCouncilAdvisorAdjudicator.get(settings);
	if (typeof value !== "boolean") {
		throw new CouncilConfigError(settingPath, `${settingPath}: expected true or false, got ${String(value)}`);
	}
	return value;
}

/** Parse and validate the effective council configuration without normalizing malformed input. */
export function parseCouncilConfig(settings: Settings): CouncilConfig {
	const globalPath = settings.getGlobalConfigPath();
	const projectMembers = settings.getRawSetting("council.members", "project");
	if (projectMembers.configured) {
		throw new CouncilConfigError(
			"council.members",
			`council.members: defined in project settings, which council does not support; move it to ${globalPath}`,
		);
	}

	const globalMembers = settings.getRawSetting("council.members", "global");
	if (globalMembers.configured && (globalMembers.blockedByParent || !Array.isArray(globalMembers.value))) {
		throw new CouncilConfigError(
			"council.members",
			`council.members: expected an array. Edit council.members in ${globalPath}; it looks like [${COUNCIL_MEMBER_EXAMPLE}].`,
		);
	}

	const rawMembers = settings.getRawSetting("council.members");
	const memberValues = rawMembers.configured ? rawMembers.value : cfgCouncilMembers.get(settings);
	if (!Array.isArray(memberValues)) {
		throw new CouncilConfigError(
			"council.members",
			`council.members: expected an array. Edit council.members in ${globalPath}; it looks like [${COUNCIL_MEMBER_EXAMPLE}].`,
		);
	}

	const roster = Array.from(memberValues, (value, index) => parseMember(globalPath, value, index));
	const seen = new Map<string, number>();
	for (const member of roster) {
		const duplicateIndex = seen.get(member.role);
		if (duplicateIndex !== undefined) {
			const settingPath = `council.members[${member.order}].role`;
			throw new CouncilConfigError(
				settingPath,
				`${settingPath}: ${member.role} duplicates council.members[${duplicateIndex}].role`,
			);
		}
		seen.set(member.role, member.order);
	}

	for (const member of roster) {
		// Inert parity: a disabled member is parked configuration that is never resolved for dispatch,
		// so its selector chain is never consulted — exactly like a member pinned above
		// `council.rounds`. It is tolerated to be unassigned, so it is also tolerated to be ambiguous;
		// only an enabled member must resolve to exactly one model. Re-enabling a member whose role
		// maps to several models surfaces the refusal at that point, before any spend.
		if (!member.enabled) continue;
		const resolution = resolveCouncilMemberSelector(settings, member.role);
		if (resolution.kind === "resolved" || resolution.kind === "unassigned") continue;

		const settingPath = `council.members[${member.order}].role`;
		// Two refusals for two faults: a value that is not a selector at all is a shape error, while a
		// well-formed value that resolves to not exactly one model is an ambiguity error.
		if (resolution.reason === "wrong-type") {
			throw new CouncilConfigError(
				settingPath,
				`${settingPath}: role '${member.role}' in modelRoles is not a selector string or string[]; council members need exactly one concrete provider/model.`,
			);
		}
		throw new CouncilConfigError(
			settingPath,
			`${settingPath}: role '${member.role}' maps to ${resolution.selectorCount} models through modelRoles; council members need exactly one concrete provider/model.`,
		);
	}

	const rawRounds = settings.getRawSetting("council.rounds");
	const rawRoundsValue = rawRounds.configured ? rawRounds.value : cfgCouncilRounds.get(settings);
	if (
		typeof rawRoundsValue !== "number" ||
		!Number.isSafeInteger(rawRoundsValue) ||
		rawRoundsValue < 1 ||
		rawRoundsValue > COUNCIL_MAX_ROUNDS
	) {
		throw new CouncilConfigError(
			"council.rounds",
			`council.rounds: expected 1 or ${COUNCIL_MAX_ROUNDS}, got ${String(rawRoundsValue)}`,
		);
	}
	const rounds = rawRoundsValue as 1 | 2;

	// Ordered after rounds: whether a pinned member is active at all depends on `council.rounds`, so
	// lowering the rounds is itself one of the two ways to get back under the ceiling.
	const activeCount = countActiveCouncilMembers(roster, rounds);
	if (activeCount > COUNCIL_MAX_ACTIVE_REVIEWERS) {
		throw new CouncilConfigError(
			"council.members",
			`council.members: ${activeCount} reviewers would run in ${rounds} configured round(s), above the ${COUNCIL_MAX_ACTIVE_REVIEWERS}-reviewer limit an adjudication can grade. Disable or park ${activeCount - COUNCIL_MAX_ACTIVE_REVIEWERS} member(s) in ${globalPath}, or pin them to a round above council.rounds.`,
		);
	}

	return {
		members: roster,
		rounds,
		advisor: {
			reviewers: parseAdvisorFlag(settings, "reviewers"),
			adjudicator: parseAdvisorFlag(settings, "adjudicator"),
		},
	};
}

/**
 * Whether a project-level `council.members` is configured. Council reads the
 * global roster only, so this is a fault of its own kind: it is repaired by
 * relocating the key, never by editing roster rows, which write to global.
 */
export function isProjectScopedCouncilRoster(settings: Settings): boolean {
	return settings.getRawSetting("council.members", "project").configured;
}
