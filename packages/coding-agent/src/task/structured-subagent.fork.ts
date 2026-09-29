/**
 * Fork-local extensions to the structured subagent pipeline (Council/convene
 * children). `structured-subagent.ts` keeps only thin `FORK(council)` hooks:
 * the request/policy fields are added by module augmentation, and the policy
 * and executor options are post-processed here.
 */
import path from "node:path";
import type { Rule } from "../capability/rule";
import type { Skill } from "../extensibility/skills";
import type { ContextFileEntry } from "../tools";
import type { ExecutorOptions } from "./executor";
import type { EffectiveSubagentPolicy, StructuredSubagentRequest } from "./structured-subagent";

declare module "./structured-subagent" {
	interface StructuredSubagentIdentity {
		/** Capability flag for transcript-only children that must never be contacted or controlled. */
		inspectOnly?: boolean;
	}

	interface StructuredSubagentRequest {
		/**
		 * Child execution root. Agent/capability discovery intentionally remains bound to the parent session snapshot/cwd.
		 */
		cwd?: string;
		/** Replace the selected agent's tools for this invocation. Presence also disables spawning and prewalk. */
		tools?: readonly string[];
		/** Suppress every tool source except the explicit host tool list and required yield tool. */
		restrictToolNames?: boolean;
		/**
		 * Opt a restricted child into a live advisor. Ignored when `restrictToolNames` is unset: an
		 * unrestricted child already follows the ambient `advisor.*` settings. The advisor's tools are
		 * clamped to this child's own allowlist, so re-enabling it never widens the capability surface.
		 */
		advisor?: boolean;
		/** Pass inherited AGENTS.md entries instead of the default filtered context. */
		inheritContextFiles?: boolean;
		/** Context entries appended to this child's snapshot without mutating the parent session. */
		additionalContextFiles?: readonly ContextFileEntry[];
		/** Override the parent-discovered skill snapshot; an explicit empty list suppresses inheritance. */
		skills?: readonly Skill[];
		/** Override the parent-discovered rule snapshot; an explicit empty list suppresses inheritance. */
		rules?: readonly Rule[];
		/** Override the selected agent's autoload skill names; an explicit empty list suppresses autoloading. */
		autoloadSkills?: readonly string[];
		/** Keep the requested model fixed: no auth, prewalk, or retry-chain substitution. */
		pinModel?: boolean;
	}

	interface EffectiveSubagentPolicy {
		/** Plan mode, the request, or the parent session restricts the child to its explicit tool names. */
		restrictToolNames?: boolean;
	}
}

const PLAN_MODE_TOOL_LOOKUP: Readonly<Record<string, true>> = {
	read: true,
	grep: true,
	glob: true,
	web_search: true,
	ast_grep: true,
};

/**
 * Apply request-level tool replacement and tool-name restriction to an upstream-resolved policy.
 * A caller tool list replaces the agent's (intersected with the plan-mode read-only slate in plan
 * mode) and drops spawning/prewalk; a restricted child never joins IRC.
 */
export function withForkPolicy(
	request: StructuredSubagentRequest,
	policy: EffectiveSubagentPolicy,
): EffectiveSubagentPolicy {
	const restrictToolNames =
		policy.planMode || request.restrictToolNames === true || request.session.restrictToolNames === true;
	const tools = request.tools;
	const effectiveAgent =
		tools === undefined
			? policy.effectiveAgent
			: {
					...policy.effectiveAgent,
					tools: policy.planMode ? tools.filter(tool => PLAN_MODE_TOOL_LOOKUP[tool] === true) : [...tools],
					spawns: undefined,
					prewalk: undefined,
				};
	return {
		...policy,
		effectiveAgent,
		restrictToolNames,
		enableIrc: !restrictToolNames && policy.enableIrc,
	};
}

function resolveContextFiles(request: StructuredSubagentRequest): ContextFileEntry[] | undefined {
	const inherited = request.inheritContextFiles
		? request.session.contextFiles
		: request.session.contextFiles?.filter(file => path.basename(file.path).toLowerCase() !== "agents.md");
	if (request.additionalContextFiles === undefined) return inherited;
	const byPath = new Map<string, ContextFileEntry>();
	for (const entry of inherited ?? []) byPath.set(entry.path, entry);
	for (const entry of request.additionalContextFiles) byPath.set(entry.path, entry);
	return [...byPath.values()];
}

/**
 * Overlay Council request controls onto upstream-built executor options: child cwd (and the
 * workspace tree only when it is rooted there), capability snapshots, the restricted tool
 * boundary, and model pinning.
 */
export function applyForkExecutorOptions(
	request: StructuredSubagentRequest,
	policy: EffectiveSubagentPolicy,
	options: ExecutorOptions,
): void {
	const { session } = request;
	const cwd = request.cwd ?? session.cwd;
	options.cwd = cwd;
	options.workspaceTree =
		session.workspaceTree && path.resolve(session.workspaceTree.rootPath) === path.resolve(cwd)
			? session.workspaceTree
			: undefined;

	const skills = [...(request.skills ?? session.skills ?? [])];
	const autoloadSkillNames = request.autoloadSkills ?? policy.agent.autoloadSkills ?? [];
	options.skills = skills;
	options.autoloadSkills = autoloadSkillNames
		.map(name => skills.find(skill => skill.name === name))
		.filter(skill => skill !== undefined);
	options.rules = request.rules === undefined ? session.rules : [...request.rules];
	options.contextFiles = resolveContextFiles(request);

	if (policy.restrictToolNames === true) {
		options.restrictToolNames = true;
		options.enableMCP = false;
		options.mcpManager = undefined;
		options.preloadedExtensionPaths = [];
		options.preloadedCustomToolPaths = [];
	}

	options.pinModel = request.pinModel;
	options.suppressPrewalk = request.tools !== undefined;
	options.advisor = request.advisor;
	options.inspectOnly = request.identity?.inspectOnly;
}
