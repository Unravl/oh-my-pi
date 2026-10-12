/**
 * Local-fork strict selector resolution for Council roster slots and lead roles
 * (`council/config.ts`). Unlike `resolveConfiguredModelPatterns`, a Council
 * assignment is always an explicit pin: built-in role priorities never fill an
 * unconfigured or cyclic alias, unknown `@role` aliases resolve to nothing, and
 * role values may be selector lists.
 */
import { MAX_THINKING_SUFFIX_OPTIONS, splitThinkingSuffix } from "@oh-my-pi/pi-tui/overlays/model-selector";
import { normalizeModelPatternList, resolveConfiguredModelPatterns } from "./model-resolver";
import {
	DEFAULT_MODEL_ROLE_ALIAS,
	formatModelRoleAlias,
	LEGACY_MODEL_ROLE_ALIAS_PREFIX,
	MODEL_ROLE_ALIAS_PREFIX,
	MODEL_ROLE_IDS,
	type ModelRole,
} from "./model-roles";

export interface ExplicitModelRoleLookup {
	getModelRole(role: string): string | undefined;
	/** Raw selector patterns (a string or a list); defaults to getModelRole. */
	getModelRolePatterns?(role: string): string | string[] | undefined;
}

const DEFAULT_MODEL_ROLE = "default";
const MODEL_ROLE_ALIAS_PREFIXES = [MODEL_ROLE_ALIAS_PREFIX, LEGACY_MODEL_ROLE_ALIAS_PREFIX];

/** Mirrors the module-private `ROLE_CONFIGURED_FALLBACK` in `./model-resolver`; keep in sync on merges. */
const ROLE_CONFIGURED_FALLBACK: Partial<Record<ModelRole, { role: ModelRole; configuredOnly: boolean }>> = {
	advisor: { role: "slow", configuredOnly: true },
	memory: { role: "tiny", configuredOnly: false },
	tiny: { role: "smol", configuredOnly: false },
};

function rolePatterns(lookup: ExplicitModelRoleLookup, role: string): string | string[] | undefined {
	return lookup.getModelRolePatterns?.(role) ?? lookup.getModelRole(role);
}

function aliasPrefixLength(value: string): number | undefined {
	if (value === DEFAULT_MODEL_ROLE_ALIAS || value.startsWith(`${DEFAULT_MODEL_ROLE_ALIAS}:`)) return 0;
	return MODEL_ROLE_ALIAS_PREFIXES.find(prefix => value.startsWith(prefix))?.length;
}

/** Split a `:<level>` suffix off a role-alias selector (`@role:high`, `*:xhigh`, `pi/role:low`). */
export function splitRoleAliasThinkingSuffix(value: string) {
	return splitThinkingSuffix(
		value,
		aliasPrefixLength(value) ?? LEGACY_MODEL_ROLE_ALIAS_PREFIX.length,
		MAX_THINKING_SUFFIX_OPTIONS,
	);
}

function aliasRole(value: string, lookup: ExplicitModelRoleLookup): string | undefined {
	const normalized = value.trim();
	const prefixLength = aliasPrefixLength(normalized);
	if (prefixLength === undefined) return undefined;
	const candidate = normalized === DEFAULT_MODEL_ROLE_ALIAS ? DEFAULT_MODEL_ROLE : normalized.slice(prefixLength);
	if ((MODEL_ROLE_IDS as string[]).includes(candidate) || rolePatterns(lookup, candidate) !== undefined) {
		return candidate;
	}
	return undefined;
}

function resolveExplicitPattern(
	value: string,
	lookup: ExplicitModelRoleLookup,
	visited: Set<string>,
): string[] | undefined {
	const normalized = value.trim();
	if (!normalized) return undefined;
	const { base, level } = splitRoleAliasThinkingSuffix(normalized);
	const role = aliasRole(base, lookup);
	if (!role) return aliasPrefixLength(normalized) === undefined ? [normalized] : undefined;
	// A cycle back onto a role on this chain resolves to nothing (no built-in chain to fall back to).
	if (visited.has(role)) return [];
	visited.add(role);

	const configured = rolePatterns(lookup, role);
	const configuredFallback = (MODEL_ROLE_IDS as string[]).includes(role)
		? ROLE_CONFIGURED_FALLBACK[role as ModelRole]
		: undefined;
	// Built-in configured fallbacks (advisor → slow, memory → tiny, tiny → smol) still apply, resolved
	// like any role selector; entries cycling back onto this chain are dropped.
	const fallbackPatterns =
		configured ||
		!configuredFallback ||
		(configuredFallback.configuredOnly && !lookup.getModelRole(configuredFallback.role)?.trim())
			? undefined
			: resolveConfiguredModelPatterns(formatModelRoleAlias(configuredFallback.role), {
					getModelRole: candidate => {
						const patterns = rolePatterns(lookup, candidate);
						return Array.isArray(patterns) ? patterns.join(",") : patterns;
					},
				}).filter(pattern => {
					const patternRole = aliasRole(splitRoleAliasThinkingSuffix(pattern).base, lookup);
					return !patternRole || !visited.has(patternRole);
				});
	const sourcePatterns = configured ? normalizeModelPatternList(configured) : (fallbackPatterns ?? []);
	if (sourcePatterns.length === 0) return undefined;

	// A configured role value may itself be an alias, or a list of them: expand each once more
	// against a copy of this chain so an unresolved alias never leaks out.
	const resolved = sourcePatterns.flatMap(pattern => resolveExplicitPattern(pattern, lookup, new Set(visited)) ?? []);
	if (resolved.length === 0) return undefined;
	return level ? resolved.map(pattern => `${pattern}:${level}`) : resolved;
}

/** Resolve an explicitly configured selector chain without built-in role-priority defaults. */
export function resolveExplicitModelPatterns(
	value: string | string[] | undefined,
	lookup: ExplicitModelRoleLookup,
): string[] {
	return normalizeModelPatternList(value).flatMap(pattern => resolveExplicitPattern(pattern, lookup, new Set()) ?? []);
}
