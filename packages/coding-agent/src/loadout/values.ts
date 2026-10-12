import { ThinkingLevel } from "@oh-my-pi/pi-agent-core";
import {
	formatModelSelectorValue,
	MAX_THINKING_SUFFIX_OPTIONS,
	parseModelString,
} from "@oh-my-pi/pi-tui/overlays/model-selector";
import { getConfiguredThinkingLevelMetadata } from "@oh-my-pi/pi-tui/thinking";
import { isRecord } from "@oh-my-pi/pi-utils";
import { cfgAdvisorEnabled } from "../advisor/settings";
import { normalizeModelPatternList } from "../config/model-resolver";
import { splitRoleAliasThinkingSuffix } from "../config/model-resolver.fork";
import {
	DEFAULT_MODEL_ROLE_ALIAS,
	getKnownRoleIds,
	getRoleInfo,
	LEGACY_MODEL_ROLE_ALIAS_PREFIX,
	MODEL_ROLE_ALIAS_PREFIX,
} from "../config/model-roles";
import { councilRoleLabel } from "../config/model-roles.fork";
import type { SettingValueOf } from "../config/registry";
import type { Settings } from "../config/settings";
import {
	COUNCIL_ADJUDICATOR_ROLE,
	COUNCIL_ADVISOR_ROLE,
	COUNCIL_PLANNER_ROLE,
	COUNCIL_ROLE_ID,
} from "../council/config";
import {
	type CouncilMemberSetting,
	cfgCouncilAdvisorAdjudicator,
	cfgCouncilAdvisorReviewers,
	cfgCouncilMembers,
	cfgCouncilRounds,
} from "../council/settings";
import type { AgentSession } from "../session/agent-session";
import { cfgCompactionThresholdTokens } from "../session/context-settings";
import { cfgDefaultThinkingLevel } from "../session/settings";
import { cfgTaskAgentAdvisor } from "../task/settings";
import { cfgLoadoutSubagentAdvisors } from "./settings";
import {
	LOADOUT_ADVISOR_ROLE,
	LOADOUT_NAME_PATTERN,
	LOADOUT_RESERVED_NAMES,
	LOADOUT_ROLE_ROWS,
	type LoadoutState,
	type LoadoutValues,
	UNASSIGNED_ROLE_FALLBACKS,
} from "./types";

/** Error text for an unusable loadout name, else undefined. */
export function loadoutNameError(name: string): string | undefined {
	if (!LOADOUT_NAME_PATTERN.test(name)) {
		return `Loadout names must start with a letter and use only letters, digits, "_" or "-".`;
	}
	if (Object.hasOwn(LOADOUT_RESERVED_NAMES, name)) return `"${name}" is reserved for /loadout subcommands.`;
	return undefined;
}

/** Model roles a loadout with this roster sets, in presentation order. */
export function loadoutRequiredRoles(members: readonly CouncilMemberSetting[]): string[] {
	return [
		...new Set<string>([
			...LOADOUT_ROLE_ROWS,
			...members.map(member => member.role),
			COUNCIL_ADJUDICATOR_ROLE,
			LOADOUT_ADVISOR_ROLE,
		]),
	];
}

function normalizeMember(member: CouncilMemberSetting): CouncilMemberSetting {
	return member.round === undefined
		? { role: member.role, enabled: member.enabled }
		: { role: member.role, enabled: member.enabled, round: member.round };
}

function parseMembers(raw: unknown): CouncilMemberSetting[] | string {
	if (!Array.isArray(raw)) return "councilMembers must be a list";
	const members: CouncilMemberSetting[] = [];
	const seen = new Set<string>();
	for (const [index, entry] of raw.entries()) {
		const at = `councilMembers[${index}]`;
		if (!isRecord(entry)) return `${at} must be a mapping`;
		const { role, enabled, round } = entry;
		if (typeof role !== "string" || !COUNCIL_ROLE_ID.test(role)) return `${at}.role must be a council role id`;
		if (role === COUNCIL_PLANNER_ROLE || role === COUNCIL_ADJUDICATOR_ROLE || role === COUNCIL_ADVISOR_ROLE) {
			return `${at}.role "${role}" is reserved`;
		}
		if (seen.has(role)) return `${at}.role "${role}" is duplicated`;
		seen.add(role);
		if (typeof enabled !== "boolean") return `${at}.enabled must be true or false`;
		if (round !== undefined && round !== 1 && round !== 2) return `${at}.round must be 1 or 2`;
		members.push(normalizeMember({ role, enabled, round }));
	}
	return members;
}

/** Validate and normalize raw loadout values; returns an error string on failure. */
export function parseLoadoutValues(raw: unknown, opts: { requireDefault: boolean }): LoadoutValues | string {
	if (!isRecord(raw)) return "loadout must be a mapping";
	const councilMembers = parseMembers(raw.councilMembers);
	if (typeof councilMembers === "string") return councilMembers;
	const { councilRounds, councilAdvisor } = raw;
	if (councilRounds !== 1 && councilRounds !== 2) return "councilRounds must be 1 or 2";
	if (!isRecord(councilAdvisor)) return "councilAdvisor must be a mapping";
	if (typeof councilAdvisor.reviewers !== "boolean") return "councilAdvisor.reviewers must be true or false";
	if (typeof councilAdvisor.adjudicator !== "boolean") return "councilAdvisor.adjudicator must be true or false";
	if (!isRecord(raw.models)) return "models must be a mapping";
	const rawModels = raw.models;
	const required = loadoutRequiredRoles(councilMembers);
	for (const role of required) {
		if (!Object.hasOwn(rawModels, role)) return `models.${role} is missing`;
	}
	for (const role of Object.keys(rawModels)) {
		if (!required.includes(role)) return `models.${role} is not part of this loadout`;
	}
	const models: Record<string, string | null> = {};
	for (const role of required) {
		const value = rawModels[role];
		if (value !== null && (typeof value !== "string" || value.trim() === "")) {
			return `models.${role} must be a model selector or null`;
		}
		models[role] = value;
	}
	if (opts.requireDefault && typeof models.default !== "string") return "models.default must be assigned";
	if (typeof raw.advisor !== "boolean") return "advisor must be true or false";
	if (typeof raw.subagentAdvisors !== "boolean") return "subagentAdvisors must be true or false";
	const limit = raw.compactionTokenLimit;
	if (typeof limit !== "number" || !Number.isInteger(limit) || (limit !== -1 && limit < 1)) {
		return "compactionTokenLimit must be -1 or a positive integer";
	}
	return {
		models,
		councilMembers,
		councilRounds,
		councilAdvisor: { reviewers: councilAdvisor.reviewers, adjudicator: councilAdvisor.adjudicator },
		advisor: raw.advisor,
		subagentAdvisors: raw.subagentAdvisors,
		compactionTokenLimit: limit,
	};
}

/** Validate and normalize a recorded loadout state (values + session pins). */
export function parseLoadoutState(raw: unknown, opts: { requireDefault: boolean }): LoadoutState | string {
	if (!isRecord(raw)) return "state must be a mapping";
	const values = parseLoadoutValues(raw.values, opts);
	if (typeof values === "string") return values;
	if (!isRecord(raw.pins)) return "pins must be a mapping";
	const { roles: rawRoles, defaultThinkingLevel } = raw.pins;
	if (!isRecord(rawRoles)) return "pins.roles must be a mapping";
	const roles: Record<string, string | null> = {};
	for (const [role, value] of Object.entries(rawRoles)) {
		if (value !== null && (typeof value !== "string" || value === "")) {
			return `pins.roles.${role} must be a model selector or null`;
		}
		roles[role] = value;
	}
	if (!cfgDefaultThinkingLevel.accepts(defaultThinkingLevel)) return "pins.defaultThinkingLevel is invalid";
	return {
		values,
		pins: { roles, defaultThinkingLevel: defaultThinkingLevel as SettingValueOf<typeof cfgDefaultThinkingLevel> },
	};
}

export function loadoutValuesEqual(a: LoadoutValues, b: LoadoutValues): boolean {
	return Bun.deepEquals(a, b, true);
}

export function loadoutStateEqual(a: LoadoutState, b: LoadoutState): boolean {
	return Bun.deepEquals(a, b, true);
}

/** Roles a selector references through `*`, `@role`, or legacy `pi/role` patterns. */
export function aliasRolesOf(value: string, settings: Settings): string[] {
	const roles: string[] = [];
	let known: string[] | undefined;
	for (const pattern of normalizeModelPatternList(value)) {
		const { base } = splitRoleAliasThinkingSuffix(pattern);
		let role: string | undefined;
		if (base === DEFAULT_MODEL_ROLE_ALIAS) role = "default";
		else if (base.startsWith(MODEL_ROLE_ALIAS_PREFIX)) role = base.slice(MODEL_ROLE_ALIAS_PREFIX.length);
		else if (base.startsWith(LEGACY_MODEL_ROLE_ALIAS_PREFIX)) {
			const rest = base.slice(LEGACY_MODEL_ROLE_ALIAS_PREFIX.length);
			known ??= getKnownRoleIds(settings);
			if (known.includes(rest)) role = rest;
		}
		if (role && !roles.includes(role)) roles.push(role);
	}
	return roles;
}

/** Breadth-first closure of roles the loadout's selectors resolve through, outside `values.models`. */
export function computeDependencyPins(
	values: LoadoutValues,
	settings: Settings,
	existing: Readonly<Record<string, string | null>> = {},
): Record<string, string | null> {
	const found: Record<string, string | null> = {};
	const queue: string[] = [];
	const enqueueFrom = (value: string | null, role: string) => {
		if (value === null) {
			const fallback = UNASSIGNED_ROLE_FALLBACKS[role];
			if (fallback) queue.push(fallback);
		} else {
			queue.push(...aliasRolesOf(value, settings));
		}
	};
	for (const [role, value] of Object.entries(values.models)) enqueueFrom(value, role);
	const visited = new Set<string>();
	while (queue.length > 0) {
		const role = queue.shift() as string;
		if (visited.has(role) || Object.hasOwn(values.models, role)) continue;
		visited.add(role);
		const value = Object.hasOwn(existing, role) ? existing[role] : (settings.getModelRole(role) ?? null);
		if (!Object.hasOwn(existing, role)) found[role] = value;
		enqueueFrom(value, role);
	}
	return { ...existing, ...found };
}

/** The effective loadout state of a session's settings. */
export function readEffectiveState(settings: Settings, pinRoles: Iterable<string>): LoadoutState {
	const councilMembers = structuredClone(cfgCouncilMembers.get(settings)).map(normalizeMember);
	const models: Record<string, string | null> = {};
	for (const role of loadoutRequiredRoles(councilMembers)) models[role] = settings.getModelRole(role) ?? null;
	const roles: Record<string, string | null> = {};
	for (const role of pinRoles) roles[role] = settings.getModelRole(role) ?? null;
	const limit = cfgCompactionThresholdTokens.get(settings);
	return {
		values: {
			models,
			councilMembers,
			councilRounds: cfgCouncilRounds.get(settings) === 2 ? 2 : 1,
			councilAdvisor: {
				reviewers: cfgCouncilAdvisorReviewers.get(settings),
				adjudicator: cfgCouncilAdvisorAdjudicator.get(settings),
			},
			advisor: cfgAdvisorEnabled.get(settings),
			subagentAdvisors: cfgLoadoutSubagentAdvisors.get(settings) === "on",
			compactionTokenLimit: limit <= 0 ? -1 : limit,
		},
		pins: { roles, defaultThinkingLevel: cfgDefaultThinkingLevel.get(settings) },
	};
}

/** Capture the session's current settings as loadout values (no active loadout). */
export function captureLoadoutValues(session: AgentSession): LoadoutValues | string {
	const settings = session.settings;
	const values = readEffectiveState(settings, []).values;
	values.advisor = session.isAdvisorEnabled();
	const blanket = cfgLoadoutSubagentAdvisors.get(settings);
	if (blanket !== "inherit") {
		values.subagentAdvisors = blanket === "on";
	} else {
		const taskAdvisor = cfgTaskAgentAdvisor.get(settings).task?.trim().toLowerCase();
		values.subagentAdvisors =
			taskAdvisor !== undefined && taskAdvisor !== "" && taskAdvisor !== "off" && taskAdvisor !== "false";
	}
	if (values.models.default === null) {
		const model = session.model;
		if (!model) return "No default model to capture";
		values.models.default = formatModelSelectorValue(
			`${model.provider}/${model.id}`,
			session.configuredThinkingLevel(),
		);
	}
	return values;
}

export function loadoutRoleLabel(role: string, settings: Settings): string {
	if (role === COUNCIL_ADJUDICATOR_ROLE || /^council\d+$/.test(role)) return councilRoleLabel(role);
	const name = getRoleInfo(role, settings).name;
	return name.toLowerCase() === role.toLowerCase() ? name : `${name} (${role})`;
}

export function formatRoleValue(value: string | null): string {
	if (value === null) return "unassigned";
	const parsed = parseModelString(value, MAX_THINKING_SUFFIX_OPTIONS);
	if (!parsed) return value;
	const level = parsed.thinkingLevel;
	const base = `${parsed.provider}/${parsed.id}`;
	return level !== undefined && level !== ThinkingLevel.Inherit
		? `${base} · ${getConfiguredThinkingLevelMetadata(level).label}`
		: base;
}

export function formatTokenLimit(limit: number): string {
	if (limit === -1) return "Default (percentage)";
	const options = cfgCompactionThresholdTokens.ui?.options;
	const option = options && options !== "runtime" ? options.find(entry => entry.value === String(limit)) : undefined;
	return option?.label ?? `${limit.toLocaleString()} tokens`;
}

export function summarizeLoadout(values: LoadoutValues): string {
	return `${formatRoleValue(values.models.default)} · advisor ${values.advisor ? "on" : "off"} · subagent advisors ${values.subagentAdvisors ? "on" : "off"} · compaction ${formatTokenLimit(values.compactionTokenLimit)}`;
}
