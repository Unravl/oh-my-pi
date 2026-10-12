/**
 * Fork-local bundled agents (Council roles, the Plan Reviewer, and the librarian), embedded at
 * build time and spliced into upstream's `EMBEDDED_AGENT_DEFS`.
 */
import councilAdjudicatorMd from "../prompts/agents/council-adjudicator.md" with { type: "text" };
import councilConsultantMd from "../prompts/agents/council-consultant.md" with { type: "text" };
import councilMemberMd from "../prompts/agents/council-member.md" with { type: "text" };
import councilScoutMd from "../prompts/agents/council-scout.md" with { type: "text" };
import librarianMd from "../prompts/agents/librarian.md" with { type: "text" };
import planReviewerMd from "../prompts/agents/plan-reviewer.md" with { type: "text" };

/** FORK(council): bundled agent markdown files, in bundled-agent listing order. */
export const FORK_EMBEDDED_AGENT_DEFS: readonly { fileName: string; template: string }[] = [
	{ fileName: "librarian.md", template: librarianMd },
	{ fileName: "council-member.md", template: councilMemberMd },
	{ fileName: "council-consultant.md", template: councilConsultantMd },
	{ fileName: "council-adjudicator.md", template: councilAdjudicatorMd },
	{ fileName: "council-scout.md", template: councilScoutMd },
	// FORK(plan-review): read-only Plan Reviewer spawned by plan-review/controller.ts.
	{ fileName: "plan-reviewer.md", template: planReviewerMd },
];
