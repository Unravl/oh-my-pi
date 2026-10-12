---
description: Council invariants (round membership, advisors, subagents, planner, origin) for packages/coding-agent/src/council/
alwaysApply: true
---
## Council

Invariants that are easy to get wrong and expensive when you do. `packages/coding-agent/src/council/`, documented in `docs/council.md`.

### Round membership

`councilMemberRounds(member, configuredRounds)` in `council/config.ts` is the **single authority**. Never re-derive round membership inline.

- **An omitted `round` means EVERY configured round.** Such a member is therefore *always* in round 1. It is not "unassigned" or "round-less" — it is in every round, and code that filters for round 1 MUST include it.
- A `round` pinned at or below `council.rounds` serves exactly that round.
- A `round` pinned **above** `council.rounds` yields the empty array. That empty set is the one canonical encoding of *inert*: parked configuration that never runs, is never credential-checked, never reaches the manifest roster, and never degrades a run.
- `enabled: false` is a separate axis. A member can be disabled, inert, or both.

**Rounds only exist in a dispatch.** A consult runs no rounds, so a `round` pin has nothing to schedule and MUST NOT exclude anybody: `resolveCouncilRoster` takes `scope: "rounds" | "all"`, and a consult uses `"all"` so every *enabled* member with a resolvable model answers. Round staffing (`COUNCIL_ROUND_UNSTAFFED`) is likewise dispatch-only.

### Advisors

The `advisor` model role is a **single shared model**, so attaching it to several council children correlates outputs whose only value is being independent.

- An **agent-convened** run (`origin: "agent"` — the `convene` tool) attaches **no advisor to any child**: not a reviewer, not the adjudicator. An agent asking the council is buying the assigned models' own judgment; a common advisor manufactures the agreement it would then report as consensus.
- The operator's `council.advisor.*` toggles (`reviewers`, `adjudicator`) keep applying in full to `/council`. Do not "helpfully" extend the suppression to it.
- There is no planner child to attach an advisor to, and no planner toggle: the planner is Main, which follows the session's own `advisor.enabled`, like a Main-mode adjudicator.

### Council subagents

Council children may spawn only `council-scout` (`requestPolicy` in `council/preflight.ts`). A council subagent MUST run on the **spawning member's own model** — never a shared role model (`@smol`, `advisor`, …). `council-scout` therefore declares no `model:`; adding one funnels every reviewer's evidence through one model, the same correlation the advisor rule forbids. Advisors attached to a child MUST never receive `task`. Subagent spend (`SingleResult.subagentUsage`) is folded into the spawning role's bucket by `councilChildUsage`, the single authority for a child's charge.

### Planner

The planner is **always Main** — never a subagent, never a model role. `planner` survives only as a reserved roster id.

- `origin: "agent"` requires a supplied `draft`: `start()` refuses without one (`COUNCIL_DRAFT_INVALID`), the draft is persisted before kickoff, and a resumed agent-origin run with no draft fails `COUNCIL_PLAN_MISSING` rather than planning in Main.
- `origin: "command"` with no persisted draft plans in-session: a hidden `council-planning` assignment, a handler on the `xd://council` slot, and a raw-Markdown submission.
- Planning turns **never** set the owned-turn flag (`mainTurnOwned`). The user steers and Esc-interrupts Main freely while it plans; cancel aborts only a planning turn the coordinator started, never one the user started. Owned turns are for Main-mode adjudication alone.

### Origin

`CouncilManifestV2.origin` is durable and decides two coupled things: the published stem (`-plan.md` for `command`, `-brief.md` for `agent`) and whether Main may adjudicate. They MUST agree — `parseCouncilManifest` refuses a mismatch as corrupt, because the stem is the entire mechanism keeping an agent's brief out of `listPlanFiles` and the plan-approval overlay. An agent-convened run can never adjudicate in Main (the tool call holding the turn is what Main would have to finish first), so its adjudicator is always delegated.
