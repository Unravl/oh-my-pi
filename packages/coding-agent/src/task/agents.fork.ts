/**
 * Fork-local bundled agents (Council roles and the librarian), embedded at
 * build time and spliced into upstream's `EMBEDDED_AGENT_DEFS`.
 */
import councilAdjudicatorMd from "../prompts/agents/council-adjudicator.md" with { type: "text" };
import councilConsultantMd from "../prompts/agents/council-consultant.md" with { type: "text" };
import councilMemberMd from "../prompts/agents/council-member.md" with { type: "text" };
import councilPlannerMd from "../prompts/agents/council-planner.md" with { type: "text" };
import librarianMd from "../prompts/agents/librarian.md" with { type: "text" };

/** FORK(council): bundled agent markdown files, in bundled-agent listing order. */
export const FORK_EMBEDDED_AGENT_DEFS: readonly { fileName: string; template: string }[] = [
	{ fileName: "librarian.md", template: librarianMd },
	{ fileName: "council-planner.md", template: councilPlannerMd },
	{ fileName: "council-member.md", template: councilMemberMd },
	{ fileName: "council-consultant.md", template: councilConsultantMd },
	{ fileName: "council-adjudicator.md", template: councilAdjudicatorMd },
];
