# Council

Council sends one task to an ordered roster of independently configured models, has each of them review it, adjudicates the findings into a single plan, and publishes that plan into the session-local `local://` cache. It is durable: every phase is checkpointed to disk, so an interrupted run can be resumed in the same session.

This guide is the reference for how a run behaves. For the YAML keys see [Settings](#settings); for how roster roles map onto model selectors see [Model Hub](#model-hub).

## Commands

| Form                        | Effect                                                                                        |
| --------------------------- | --------------------------------------------------------------------------------------------- |
| `/council <task>`           | Start a run. Dispatches immediately, with no confirmation step.                               |
| `/council status`           | Report the active run, or the configured idle roster when none is active.                     |
| `/council cancel`           | Cancel the active run (or an in-flight preflight).                                            |
| `/council resume [run-id]`  | Resume an interrupted run of the current session. Without an id, the newest resumable one.    |
| `/council config`           | Open the Model Hub **Roles & Council** section (TUI); print editable YAML guidance elsewhere. |
| `/council demo [scenario]`  | Play a mock council to preview the UI (TUI only; see [Previewing the UI](#previewing-the-ui)). |
| `/council -- <task>`        | Escape hatch: run a task whose first word is `status`, `cancel`, `resume`, `config`, or `demo`. |

Those five subcommand words are the entire reserved set. A single-typo first token with no trailing text is refused with a suggestion rather than being run as a task, and the refusal names the `--` escape.

`/council` is never forwarded as an ordinary user prompt: every branch consumes the slash command, so your task text never becomes a visible user turn. It reaches Main only through Council's own hidden assignments: the planning assignment, because your main session always drafts the plan (see [Planning](#planning)), and, in the default adjudication mode, the adjudication assignment, which embeds the task alongside the draft and the reviewer reports. With a `modelRoles.adjudicator` assigned, adjudication gets the task only through the Council child.

## The agent-facing tool

Everything below describes a run the operator started. The agent can also convene the council itself, through the `convene` tool, without anyone typing `/council`. It has two actions and is documented in full in [Tools › convene](./tools/convene.md).

| Action    | What runs                                                    | What comes back                                                            |
| --------- | ------------------------------------------------------------ | -------------------------------------------------------------------------- |
| `consult` | Every active reviewer answers one question, in parallel      | One prose answer per reviewer, plus each `history://<agent-id>`             |
| `plan`    | Your draft, reviewed by the roster, then a delegated adjudicator | The adjudicated plan, plus `local://council-<slug>-brief.md`          |

`consult` is the council's roster without its planning apparatus: no draft, no adjudicator, no manifest, no publication, no rounds. It is consequently **not resumable**, absent from `/council status`, and outside the one-run-per-session slot — it neither blocks nor is blocked by a `/council` run. Reviewer transcripts are still durable.

Because a consult runs no rounds, a member's `round` pin has nothing to schedule and does not gate it: **every enabled member with an assigned model answers**, including one pinned above `council.rounds` that a real run would park as inert. (A member with `round` omitted serves every configured round anyway, so it is always in round 1 either way.)

`plan` is this document's run, driven by the coordinator, with the same durability, resume, cancellation, pane, cards, and stats. It is available only in the main session; a subagent gets `consult`. Four things differ, all following from the durable `origin` field the manifest now records:

- **The calling agent is the planner.** It investigates, settles open questions with you (through `ask`), and passes its complete Markdown draft as `draft`. A `plan` call with a missing or blank `draft` is refused by the tool itself before anything resolves ("`convene` with `action: "plan"` needs `draft`: your complete Markdown draft plan. Investigate and write it first, then convene the council to review it."), and a supplied draft that fails validation is refused in preflight with `COUNCIL_DRAFT_INVALID`; neither spends. The validated draft is written to `draft.md` and checkpointed before the kickoff line, so an agent-convened run never enters in-session planning.
- **The adjudicator is always delegated.** Main-mode adjudication waits for your session to go idle, and the tool call holding your turn is exactly what would have to finish first, so it would deadlock. With `modelRoles.adjudicator` unassigned, adjudication falls back to a delegated child pinned to Main's already-validated model and preflight warns — never a model the run has not already resolved and credential-checked.
- **No advisor attaches to any child.** Not a reviewer, not the adjudicator, whatever `council.advisor.*` says. The `advisor` role is a *single shared model*, so watching several council children with it correlates outputs whose whole value is independence — it would manufacture the agreement the agent then reports to you as consensus. Your toggles keep applying in full to `/council`.
- **The plan publishes as a brief.** The output path is `council-<slug>-brief.md`, not `council-<slug>-plan.md`. The plan listing matches `*plan.md`, so a brief is invisible to it, and the Council controller skips the plan-approval overlay: **you are never shown an approval screen for a plan you did not ask for.** The agent reads the brief and acts, or tells you what it said.

`/council resume` reads the origin back off the manifest, so resuming an agent-convened run keeps its delegated adjudicator rather than being refused for an adjudicator change you never made. Such a run always has its draft on disk before it starts; one found without a draft fails with `COUNCIL_PLAN_MISSING`, because only the agent that convened it could supply one.

Set `council.tool: false` to remove the tool. The slash command is unaffected.

## The roster

The roster lives in global `council.members` and is an ordered list of `{ role, enabled, round? }` entries. It defaults to `council1` through `council4`, all enabled. Roster ids are ordinary custom model roles, so each one must be assigned exactly one selector in `modelRoles`; on a fresh install nothing is assigned, and the first `/council <task>` refuses until you assign the enabled members in **Roles & Council**.

Two ids are reserved and can never appear in `council.members`:

- **`planner`** names the drafting phase. It is not a model role: the planner is always your main session, which drafts in-session for `/council` (see [Planning](#planning)) and passes its own draft when it convenes the council through `convene`.
- **`adjudicator`** is the one council lead and judges the findings. Unassigned, your main session adjudicates in-session through [`xd://council`](#xdcouncil).

A member's optional `round` pins it to that review round; omitting it runs the member in every configured round. `council.rounds` selects one or two rounds. A member that is disabled, or pinned above `council.rounds`, is **inert**: it is kept in the roster and shown in the Model Hub, but it never runs, is never credential-checked, never counts toward any limit, and never marks a run degraded. Every configured round must have at least one active member.

Operator-facing surfaces render roster ids as stable labels (`Reviewer 1`, `Planner`, `Adjudicator`; a custom id like `judge2` becomes `Judge 2`). The durable ids stay raw everywhere they are load-bearing: config paths, YAML, `@councilN` selectors, manifest keys, and artifact filenames.

### The 64-active-reviewer limit

At most 64 reviewers may be *active* (enabled and serving a configured round) at once. This is a **representability** limit, not a fan-out limit: the adjudication grade schema addresses each reviewer by a 1-based `slot` whose `maximum` is that same constant, so a 65th active reviewer could be launched and billed but never graded. Configuration parsing refuses before anything runs, naming the observed count, the limit, and your global config path, and it offers both repairs: disable the surplus members, or pin them to a round above `council.rounds`. The check runs after `council.rounds` is parsed, precisely because lowering the rounds is one of those two repairs.

How many reviewers actually run *simultaneously* is a separate question, governed by machinery Council does not own. Every council child is launched through the session spawn permit, so `task.maxConcurrency` (default `32`, `0` meaning unlimited) bounds concurrent children, and provider request limits apply on top. Council adds no semaphore of its own.

A structurally valid manifest recorded by an earlier build with more than 64 roster entries still parses, so its status, history, HUD, and stats keep rendering. It is deliberately not resumable, and the refusal comes from the *artifact*, not from your live configuration: an eligibility check on the persisted roster runs before fresh preflight, so reducing your current roster below 64 does not make that run resumable again. `/council resume` with no id skips it, and its ordinary resume hint is suppressed; `/council resume <run-id>` refuses with `COUNCIL_CONFIG_INVALID` naming the run, the observed reviewer count, and the 64-reviewer limit. It is never reported as corrupt. The recovery is to reduce the active roster and start a new run, not to rewrite durable history.

## Settings

Council runs an independent, ordered model roster over a task, adjudicates the reviews, and publishes one plan to `local://council-<slug>-plan.md` when successful. It creates no file in your working tree. Configure the roster in the global settings file and assign each roster role exactly one model selector through `modelRoles`:

```yaml
modelRoles:
  adjudicator: openai/gpt-5.5:high
  council1: anthropic/claude-opus-4-5
  council2: openai/gpt-5.5:high
  council3: google/gemini-3.1-pro-preview
  council4: xai/grok-4

council:
  members:
    - role: council1
      enabled: true
      round: 1
    - role: council2
      enabled: true
      round: 1
    - role: council3
      enabled: true
      round: 2
    - role: council4
      enabled: true
  rounds: 2
  mirrorTranscript: true
  advisor:
    reviewers: false
    adjudicator: false
```

| Key                           | Type    | Default                                    | Notes                                                                                                                                                                                                                                              |
| ----------------------------- | ------- | ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `council.members`             | array   | `council1` through `council4`, all enabled | Global-only ordered roster of `{ role, enabled, round? }` entries. Project configuration is rejected. Every enabled, active role must resolve through `modelRoles` to one model. `planner` and `adjudicator` are reserved and cannot be roster ids. At most 64 members may be active at once. |
| `council.rounds`              | number  | `1`                                        | Number of independent review rounds: `1` or `2`.                                                                                                                                                                                                   |
| `council.mirrorTranscript`    | boolean | `true`                                     | Live-mirror the turns of a council child that is running alone in its phase into the main transcript. This controls only the live mirror: the blocks write no session entry and are not replayed by a durable transcript rebuild. Use `history://<agent-id>` for the child's own transcript. |
| `council.advisor.reviewers`   | boolean | `false`                                    | Attach a live advisor (the `advisor` model role) to every reviewer. Its tools are clamped to the reviewer's read-only allowlist and its spend is billed to that reviewer.                                                                           |
| `council.advisor.adjudicator` | boolean | `false`                                    | Same, for a delegated adjudicator only. A main-session adjudicator follows the global `advisor.enabled`.                                                                                                                                           |
| `council.tool`                | boolean | `true`                                     | Expose the agent-callable `convene` tool. `consult` asks every active reviewer one question in parallel; `plan` runs a full adjudicated council and returns the plan as a brief that never enters plan review. Both spend on every configured role. See [Tools › convene](./tools/convene.md). |

A member's optional `round` pins it to that review round; omitting it runs the member in every configured round. A member pinned above `council.rounds` is kept in the roster and shown in the Model Hub, but it never runs, is never credential-checked, and never marks a run degraded. Every configured round must have at least one enabled member, or the run refuses before spend.

`modelRoles.adjudicator` is the one council lead. The planner has no model role: your main session always drafts the plan. An unassigned `adjudicator` keeps adjudication in your main session, which is the historical behaviour. An agent-convened run is the one exception: it cannot adjudicate in your session without deadlocking against its own tool call, so an unassigned `adjudicator` there falls back to a delegated child pinned to Main's model and warns.

Keys left behind by earlier builds are harmless. A leftover `planner` flag under `council.advisor` in your config file is ignored. A leftover `modelRoles.planner` is an ordinary custom role that nothing reads; the Model Hub lists it with the other roles so you can clear it.

The Model Hub **Roles** view includes a **Roles & Council** section for assigning the adjudicator, assigning each member's model, enabling or disabling members, changing their order, setting a member's round with `r`, toggling the two advisors, and editing the roster. `/council config` opens that section.

`/council <task>` starts a run, `/council status`, `/council cancel`, and `/council resume [run-id]` manage it, and `/council config` opens the roster editor. A run dispatches immediately without a confirmation step, and any unavailable enabled member blocks the whole dispatch before model spend rather than silently shrinking the roster.

A successful run publishes exactly one plan, at `local://council-<slug>-plan.md`, and creates nothing in your working tree. The slug is derived deterministically from the task text (a word-aligned 48-character slug), not from a title model.

## Model Hub

The **Roles** view in Model Hub has a **Roles & Council** section. Its ordered roster defaults to enabled `council1` through `council4`; each member gets one model selector through the corresponding `modelRoles` entry. Roster slots display as `Reviewer 1`…`Reviewer N` (a `modelTags[role].name` overrides that in this editor only); the durable ids stay `councilN`, so `modelRoles`, `council.members`, and `@councilN` selectors are unaffected. From this section you can assign a model, enable or disable a member, reorder members, set a member's review round with `r`, or edit the roster. `/council config` opens the section directly.

One reserved lead role sits above the roster and is assigned the same way:

- `modelRoles.adjudicator` delegates judging to a pinned child agent. Unassigned, your main session adjudicates in-session, which is the historical behaviour.

There is no Planner row: the planner is always your main session, so there is no model to assign. `planner` and `adjudicator` stay reserved: neither can be used as a `council.members` role id or taken by a new role. A `modelRoles.planner` assignment left by an earlier build appears in the ordinary roles list, where you can clear it.

The roster itself is stored only in global `council.members`; `council.rounds` selects one or two review rounds. Each member may carry an optional `round: 1 | 2`; omitting it runs that member in every configured round. A member pinned above the configured round count is preserved and shown in the Hub under a muted group, but it never runs, is never credential-checked, and never marks a run degraded. Every configured round must have at least one enabled member, or the dispatch refuses before spend. At most 64 members may be active (enabled and serving a configured round) at once; the Hub refuses a mutation that would cross that line.

Before `/council <task>` dispatches any model, every enabled, active member must have exactly one resolvable, available selector. A missing or unavailable member blocks the whole dispatch before spend rather than silently shrinking the roster.

Two per-role advisor toggles (`council.advisor.reviewers`, `council.advisor.adjudicator`) attach a live advisor, on the `advisor` model role, to that role's turns. Council children run under a read-only tool surface, and an advisor inside one is clamped to that same allowlist — an advisor configured with `write`, `edit`, or `bash` gets none of them there. Advisor spend is charged to the role it watches, so the pre-spend line and the final stats table stay reconciled. `council.advisor.adjudicator` applies only to a delegated adjudicator; a main-session adjudicator follows the global `advisor.enabled`. There is no planner toggle: the planner is your main session, which likewise follows the global `advisor.enabled`.

## Run lifecycle

### The twelve states

| State                | Operator label                    | Meaning                                                                    |
| -------------------- | --------------------------------- | -------------------------------------------------------------------------- |
| `dispatching`        | starting                          | The manifest exists on disk; no child has launched.                        |
| `planning`           | drafting the plan                 | Your main session is drafting the plan in-session; the run waits across your turns. |
| `reviewing`          | under review                      | This round's reviewer children are running.                                |
| `awaiting-main`      | waiting for your turn to finish   | Main-mode adjudication is parked, waiting to take your session's turn.     |
| `adjudicating`       | judging findings                  | The adjudicator (Main or delegated child) holds the turn.                  |
| `round-transition`   | starting next round               | Round N is adjudicated and written; round N+1 is about to launch.          |
| `publishing`         | writing the plan                  | The final adjudicated plan is being written to the plan root.              |
| `cancelling`         | cancelling                        | Cancellation accepted; children are draining (up to 5 s).                  |
| `interrupted`        | interrupted                       | **Terminal.** Stopped before finishing. Resumable.                         |
| `failed`             | failed                            | **Terminal.** A phase failed. Usually resumable; two codes are not.        |
| `completed`          | completed                         | **Terminal.** The plan was published with no degradation.                  |
| `completed-degraded` | completed with warnings           | **Terminal.** The plan was published, but something degraded the run.      |

The four terminal states latch: once a run is terminal, nothing can move it back to an in-progress state.

`round-transition` is a checkpointed boundary, not a phase children run in; a one-round run never enters it. `publishing` is wired: the coordinator transitions to it immediately before the publication step and settles (`completed` / `completed-degraded`) from there, so a crash during publication leaves the manifest visibly mid-publish rather than mid-adjudication.

`completed-degraded` is a **success** state, not a failure: the plan was published, but at least one reviewer failed or a degrading condition was flagged. Like `completed`, it is terminal and not resumable.

`cancelling` is transient. A successful `/council cancel` lands on `interrupted`, never on `cancelling`. Cancellation announces itself before the drain, aborts every child through one shared signal, waits up to 5 seconds for the checkpoint, your own turn (only if Council owns it, or Council started it for planning), and the run promise, then forces the interrupt. A reviewer that observed the abort records `cancelled`; one the coordinator swept while still running records `interrupted`.

### What actually happens

1. **Preflight** resolves everything and spends nothing (see [Preflight order](#preflight-order)).
2. The **kickoff** line is emitted, naming the planner (`planner=<model> (main)`: your session's model), the adjudicator and its mode, and each round's reviewers with their models. It precedes every council model request.
3. Your **main session** plans in-session and submits its draft to `xd://council` (see [Planning](#planning)); the accepted draft is written as `draft.md`. An agent-convened run skips this step: its caller's draft was written before the kickoff.
4. For each configured round: the round's **reviewers** run in parallel, each producing `<role>-r<round>.json`; then the **adjudicator** reads the plan plus the bounded report context and returns a revised plan, one disposition per finding, and one grade per reporting reviewer. The result is written as `round<round>.md`. A non-final round then enters `round-transition`.
5. The run enters **`publishing`**, and the final adjudicated plan is **published** to `local://council-<slug>-plan.md`.
6. The run settles as `completed` or `completed-degraded`, emits a terminal lifecycle card, and delivers one summary card with the stats table.

Both rounds use the same adjudication prompt, but round 2 carries the round-1 revised plan plus its canonical finding ids in the basis, so a delegated adjudicator that never saw round 1 still has the eligible duplicate targets.

## Preflight

`/council <task>` refuses before any council model is invoked. Refusals carry a `CouncilDispatchError` whose `spending` flag is `false`, and they are ordered deliberately so that the cheapest, most-likely faults report first.

### Preflight order

1. **Task bounds.** Non-empty after trimming, and within the 120,000-character preflight limit. An agent-convened run's `draft` is validated here too (the exact five H2 headings, at most 200,000 characters).
2. **Configuration.** Roster shape, role-id grammar, reserved and duplicate ids, configured multi-selectors, `council.rounds`, then the 64-active-reviewer cap.
3. **Enabled members.** At least one member is enabled.
4. **Round staffing.** Every configured round has at least one active member.
5. **Reviewer assignments.** Every active member has exactly one resolvable, available, credentialed model, checked sequentially in roster order. Missing assignments are collected and reported together, in roster order, using stable labels.
6. **Main, then the adjudicator.** Main is every run's planner, so your session's model, tool support, and credentials are always checked, plus the `write` tool for a `/council` run, because Main submits through `xd://council`. An agent-convened run skips the `write` check: its caller already drafted. Then the adjudicator selector; an unassigned adjudicator reuses the Main check.
7. **Repository root.** `cwd` and the Git top level are canonicalized.
8. **Instruction capture.** The AGENTS.md / CLAUDE.md snapshot is built.
9. **Subagent policy** for each member request, then the delegated adjudicator request.
10. **Publication target.** The session plan root is canonicalized and a collision-free file name is allocated.

An abort (`/council cancel`, a session transition, Esc) is checked before preflight starts and between every awaited stage, so cancellation stops preflight rather than running it to completion. These are cooperative checkpoints around APIs that do not all accept an `AbortSignal`, so a single non-cooperative operation can still run to its own completion before the next checkpoint fires.

An **unavailable member blocks the whole dispatch**. Council never silently shrinks the roster.

### Dispatch codes

| Code                              | Cause                                                                                          |
| --------------------------------- | ------------------------------------------------------------------------------------------------ |
| `COUNCIL_TASK_INVALID`            | Task is whitespace-only, or longer than 120,000 characters.                                     |
| `COUNCIL_DRAFT_INVALID`           | An agent-origin run reached the coordinator without a draft, or its supplied draft fails validation (the exact five H2 headings, at most 200,000 characters). The `convene` tool refuses a missing or blank `draft` itself, with a plain error, before this code can arise. |
| `COUNCIL_CONFIG_INVALID`          | `council.*` is malformed, uses a reserved or duplicate role id, or exceeds the 64-active cap.    |
| `COUNCIL_NO_ENABLED_MEMBERS`      | No roster member is enabled.                                                                    |
| `COUNCIL_ROUND_UNSTAFFED`         | A configured round has no active member.                                                        |
| `COUNCIL_MEMBER_MODEL_INVALID`    | A roster slot is unassigned, ambiguous, unresolvable, unavailable, or lacks credentials.        |
| `COUNCIL_ADJUDICATOR_MODEL_INVALID` | The `adjudicator` role configures several selectors, or its model is unusable.                |
| `COUNCIL_MAIN_MODEL_INVALID`      | Your session's own model is missing, cannot use tools, or lacks credentials. Checked for every run: Main is always the planner. |
| `COUNCIL_WRITE_TOOL_REQUIRED`     | A `/council` run (Main plans, and may adjudicate, through `xd://council`), but `write` is not in your active tool set, so `xd://council` is unreachable. |
| `COUNCIL_REPOSITORY_INVALID`      | The working directory or Git root cannot be canonicalized.                                      |
| `COUNCIL_INSTRUCTIONS_INVALID`    | The instruction snapshot could not be captured (symlinked, oversized, or non-UTF-8 AGENTS.md).  |
| `COUNCIL_SUBAGENT_POLICY_INVALID` | A council child's effective subagent policy cannot be resolved.                                 |
| `COUNCIL_PUBLICATION_INVALID`     | The session plan root is unusable, or the promised output path escapes it.                      |

Warnings are separate from refusals. Some are **degrading** (they set `degraded` and steer the run toward `completed-degraded`); a member pinned above `council.rounds`, or an enabled advisor with no `advisor` model assigned, is merely **advisory** and does not degrade the run.

## Planning

Your main session is always the planner. A `/council <task>` run plans **in-session**, in your own conversation, with your own model and tools; an agent-convened run arrives with the calling agent's draft already written and skips this phase entirely.

### How Main plans

Once the manifest exists and the kickoff line is out, the run enters `planning`. Council installs a planning handler on `xd://council` and, as soon as your session is idle, prompts Main with a hidden `council-planning` assignment carrying the task, the repository root, the plan contract, and how many reviewers will read the draft. From there Main:

- **Investigates** with its ordinary tools. The assignment requires it to stay read-only until the draft is accepted (read-only subagents such as scouts are allowed). This is a prompt contract, not a tool restriction: Main keeps its normal tool set.
- **Asks you** what the repository cannot settle — intent, scope, tradeoffs, acceptable risk — through the `ask` tool, or, in the TUI, by ending its turn with numbered questions. The run keeps waiting across turns: your reply is an ordinary turn, and the planning handler stays installed through it.
- **Records your answers** under a `### User decisions` subsection of `Context`. Reviewers and the adjudicator treat those decisions as authoritative: a finding that merely relitigates one is rejected, and one that proves a decision infeasible or unsafe with repository evidence is surfaced as a risk, never a silent override.
- **Submits** the draft by writing the raw Markdown plan to `xd://council` — no JSON, no code fence. The plan must carry exactly the five H2 headings `## Context`, `## Approach`, `## Critical files & anchors`, `## Verification`, `## Assumptions & contingencies`, in that order, within 200,000 characters.

The handler answers within the same turn so Main can correct itself:

| Reply | When |
| ----- | ---- |
| The acceptance text, naming how many reviewers are now reviewing and who adjudicates next | The draft is valid. |
| `Invalid council draft: …` | The draft fails validation; the reason names the defect, and Main resubmits. |
| `Council draft was already accepted.` | A second valid submission after acceptance. |
| `Council planning is no longer active.` | The planning phase has closed, been cancelled, or belongs to a stale generation. |

Reviewers start the moment the draft is accepted: Council does not wait for Main's turn to end. The accepted draft is written to `draft.md`, recorded as the `draft` plan version, and checkpointed before round 1 launches. The planner identity in the manifest is whatever model Main is running when the draft lands, so switching models mid-conversation never invalidates the draft.

### Conversational and bounded planning

- **Conversational** (the TUI): no turn budget. A Main turn that ends without a submission is normal — Main asked you something — and Council simply keeps waiting. A turn that errors is logged, not fatal.
- **Bounded** (ACP and RPC, where `/council` holds the prompt and you cannot reply in chat): Council spends at most two turns it starts itself, the assignment and one repair turn. If neither ends with an accepted draft, the run fails in phase `planner` with `COUNCIL_PLAN_MISSING`, naming the last turn's error if there was one. Here the assignment tells Main to use `ask` if it is available and otherwise record an assumption, and to submit within the turn.

In either mode, if your session never becomes idle and promptable for the planning assignment within the acquisition budget, the run fails with `COUNCIL_MAIN_TURN_ACQUISITION_EXHAUSTED`.

### Steering and Esc while Main plans

Planning turns are **not** owned turns. Council reserves your turn only for Main-mode adjudication; while Main plans:

- Messages you type steer Main normally.
- **Esc while Main is streaming** interrupts only Main's current turn, exactly as it would outside Council. The run stays in `planning` and keeps waiting for a draft.
- **Esc while Main is idle** still cancels the whole run.
- **`/council cancel`** (and a session transition) aborts a planning turn Council itself started, but never a turn you started.

### Planner spend

Planner spend is every assistant message Main completes from the start of `planning` until the draft is accepted (or the phase ends on a cancel or failure), including turns you drove during planning. It is counted per completed message rather than from a slice of the transcript, so compaction during a long planning conversation cannot rewrite it, and it is charged to `plannerUsage` and the run total when the phase closes.

## Reviewer children

### Confinement, and its limits

Every council child (reviewer, delegated adjudicator, or consultant) runs with a fixed five-tool read-only slate: `read`, `grep`, `glob`, `lsp`, `ast_grep`, with tool names restricted, plus `task` limited to spawning `council-scout`. No skills, no rules, no skill autoloading. Its model is pinned: an authentication fallback or any model drift aborts the child rather than quietly substituting a model you did not pay for. Its working directory is the canonicalized session `cwd`, and its identity is inspection-only. The planner is not a child: it is your main session, with its own tools.

A council child therefore **cannot write, edit, run a shell command, browse the web, or reach an MCP tool**, and the only subagent it can spawn is `council-scout`. A finding that would need a test run or a build to confirm cannot be confirmed by the reviewer that raised it.

This is a prompt contract plus a restricted tool-name set, **not** a sandbox and not data-source or OS-level enforcement. The retained read tools can still address internal URLs, absolute paths, and HTTP sources where those are supported, so "read-only, repository-rooted" describes intent and tool surface rather than an enforced boundary.

### Council scouts

A council child may delegate broad read-only exploration to `council-scout` subagents, several in parallel in one `task` call. The prompt treats their reports as leads: every piece of evidence a child submits must be re-verified with its own reads.

- **Own model.** `council-scout` declares no model, so it runs on the spawning child's model. A reviewer's evidence is never funnelled through a model shared by the whole roster — the same independence rule that keeps a shared advisor off agent-convened runs.
- **Read-only.** Its tools are `read`, `grep`, `glob`, `lsp`, `ast_grep`. It inherits the child's `cwd`, context files (minus `AGENTS.md`), and empty skills and rules; it gets no advisor and no model pin.
- **Synchronous.** A council child's spawns return inline rather than as background jobs, so a late scout result can never invalidate the child's strict terminal yield.
- **Depth.** `task.maxRecursionDepth` (default `2`) governs it: the child sits at depth 1 and may spawn; the scout sits at depth 2 and cannot. Set it to `1` and council children lose `task` entirely.
- **Advisors never spawn.** An advisor attached to a council child never receives `task`, even though the child's allowlist now contains it.

Scout spend is folded into the spawning role's usage bucket (see [Usage buckets](#usage-buckets)).

### No wall-clock bound

Council children pin no runtime limit of their own: `maxRuntimeMs` is not set on any reviewer or adjudicator spawn, so the executor's inherited settings apply unchanged. A reviewer is never killed for taking long, however long that is. If a run hangs, the operator's escape is **`Esc`** (or `/council cancel`), which cancels the whole run — there is no per-child timeout knob to turn.

### The shared reviewer brief

Every reviewer receives the identical review brief from `packages/coding-agent/src/prompts/council/lens.md`, compiled into the binary and copied verbatim into each roster entry of the manifest. The assigned model supplies the difference between reviewers, not the instructions.

The brief is part of the run's resume identity and is compared byte-for-byte. That is deliberate reproducibility policy: **editing `lens.md` forces a new run.** An in-flight run resumed against a build whose brief changed is refused with "the council roster changed since this run started". There is no migration and no opt-out.

### Advisors

Two independent toggles (`council.advisor.reviewers`, `council.advisor.adjudicator`) attach a live advisor, on the shared `advisor` model role, to that role's own turns. `council.advisor.adjudicator` applies only to a *delegated* adjudicator; a main-session adjudicator, like the main-session planner, follows the global `advisor.enabled`.

Advisor tools go through a **two-stage intersection**. First, a restricted session's allowlist is a hard ceiling: the advisor's candidate slate is filtered down to the council child's five read-only tools (never `task`), so an `advisor.tools` roster naming `write`, `edit`, or `bash` gets none of them inside a council child. Second, the advisor runtime intersects that ceiling with its own configured names (or the advisor default set). The advisor's own `advise` tool is added by the runtime and always survives both stages.

Advisor spend is folded into the same usage bucket as the role it watches, including for failed attempts and schema retries, so the `++` marker beside a role in the stats table always has a real number behind it. If an advisor is enabled but the `advisor` role resolves to no model, preflight warns and the advisor simply does not attach.

## Schema budgets

Council's structured outputs are bounded so that an adjudication always fits in one injectable context.

| Budget                              | Value     | Applies to                                                          |
| ----------------------------------- | --------- | --------------------------------------------------------------------- |
| Task                                | 120,000   | `/council <task>` text, checked first in preflight.                 |
| Plan                                | 200,000   | The draft `plan` and every adjudicated `plan`.                      |
| Adjudication injection cap          | 500,000   | Total characters injected into one adjudication turn.               |
| Instruction snapshot                | 512 KiB   | Total bytes of captured AGENTS.md / CLAUDE.md content.              |
| Findings per report                 | 40        | Plus per-field caps: impact and recommendation 3,000; evidence 1-12 items. |
| Grade `reason`                      | 1,000     | One grade per reporting reviewer.                                   |

Those first three do not stand alone. A **module-level composition guard** runs when any council module is imported and asserts that the fixed adjudication overhead (the task budget, the plan budget plus 5% framing, the disposition and grade allowances, and a fixed slack) plus a 100,000-character minimum report budget still fits inside the injection cap. If the three budgets are ever edited into an arrangement where a schema-valid plan and task could not be adjudicated, the guard throws at import time, so the failure surfaces on the first council import or test rather than mid-run after real spend.

At runtime the cap is enforced twice more: a pre-spend check rejects a fixed context that cannot fit even in the worst case (every roster slot graded, zero reports), and the context builder then shrinks the per-report budget in a loop before giving up. Reports are packed by severity (critical, high, medium, low) then by slot, and any overflow is reported to the adjudicator as a count plus the omitted ids. The manifest records `adjudicationBudget: { injectedChars, cap }` for the last attempt.

Severity inflation is therefore self-defeating: when the cap binds, an inflated severity displaces a real defect from another reviewer.

## Grading

The adjudicator grades each reviewer that actually reported, on `S`, `A`, `B`, `C`, `D`, by the severity and quality of what it surfaced rather than by volume. Grades are addressed by the reviewer's 1-based position in the manifest roster. `F` is deliberately absent from the schema: the harness derives it for a reviewer that never finished, because the adjudicator only ever sees submitted reports and cannot express "did not deliver".

The adjudication context always carries a one-line summary per slot (readiness, finding count) even for a zero-finding report, so every owed grade has a basis. On submission, grades must cover exactly the slots that reported, with no slot graded twice. When two rounds grade the same reviewer, the later round wins.

`grades` is optional on the adjudication payload, so a run adjudicated by an older build still loads, resumes, and renders, just without ranks.

## Adjudication

### Main mode (default)

With `modelRoles.adjudicator` unassigned, your own session judges. The run enters `awaiting-main`, waits for your session to go idle, revalidates your model and effort, then injects a hidden assignment message and moves to `adjudicating`. You answer by writing the JSON adjudication to `xd://council`. If your model or effort changed while the turn was being acquired, or the session was busy, acquisition retries; `awaiting-main` therefore persists for as long as you keep using the session.

At most two turns are spent: one initial, one repair. Two turns without a valid payload fail the run with `COUNCIL_ADJUDICATION_MISSING`.

In this mode Main judges findings against the draft it wrote itself. The assignment says so and tells it to judge on repository evidence, not authorship: a verified finding is never rejected because it contradicts Main's own draft.

Because a Main turn never returns through a subagent result, its spend is measured directly from your session's own assistant messages over the turn, and a live sampler reads the same message slice the final charge bills, so the HUD converges on the durable number instead of double-counting.

### Delegated mode

Assign `modelRoles.adjudicator` and a pinned child judges instead. It terminal-yields its adjudication, so the run never enters `awaiting-main` and never installs the adjudication handler on `xd://council`. One schema retry mirrors the reviewer path; two failures fail the run under the same `COUNCIL_ADJUDICATION_MISSING` code.

### `xd://council`

`xd://council` carries Main's submissions back to the active run in both of the phases Main takes part in: the raw Markdown draft while Main plans, and the JSON adjudication while Main adjudicates in-session. `read xd://council` returns its usage hint, unconditionally and regardless of whether a run is active:

```
Write to xd://council as plain text for the active council run: while planning, your raw Markdown draft plan; while adjudicating in this session, the JSON adjudication.
```

The draft contract and its handler replies are in [Planning](#how-main-plans). The rest of this section covers adjudication.

Every body is dispatched **unchanged** to the active run's handler — unlike the other [resolution devices](./resolve-tool-runtime.md) (`xd://resolve`, `xd://reject`, `xd://propose`), the device does not trim it. While Main adjudicates, the body is the raw JSON adjudication:

```json
{
  "plan": "## Context\n…",
  "dispositions": [{ "id": "A1", "disposition": "accepted", "reason": "…", "step": "…" }],
  "grades": [{ "slot": 1, "grade": "A", "reason": "…" }]
}
```

`plan` and `dispositions` are required and `grades` is optional; no other keys are accepted. The plan must carry Council's exact H2 headings, dispositions must match the round's finding ids exactly, `duplicateOf` is valid only on a `duplicate` disposition, and grades must cover exactly the reviewer slots that reported, each at most once.

The handler answers in the same turn so the model can correct itself: `Council adjudication accepted.` on success, `Invalid council adjudication: …` on a rejected payload, `Council adjudication was already accepted.` on a second submission, and `Council adjudication is no longer active.` for a stale generation.

**Availability follows Main's phases.** A handler is installed only while Main plans (from the start of `planning` until the draft is accepted or the phase ends) and during an in-session (`main`-mode) adjudication turn, and is cleared as soon as that phase ends. A delegated adjudicator terminal-yields its verdict instead and never installs a handler, and an agent-convened run, whose caller already drafted and whose adjudicator is always delegated, never installs one at all. Because the device rides `write`, Council refuses to dispatch a `/council` run when `write` is missing from the active tool set (`COUNCIL_WRITE_TOOL_REQUIRED`).

Writing with no handler installed fails with exactly:

```
No council run is awaiting a submission.
```

## Artifacts and recovery

### On disk

There is no per-run directory. Council artifacts are flat files directly under the session's `local://` root, named `council-<runId>-<artifact>`, and the artifact names are a closed set:

| Artifact              | Contents                                                                                          |
| --------------------- | --------------------------------------------------------------------------------------------------- |
| `manifest.json`       | The full run record: state, roster, leads, rounds, plan versions, usage, warnings, failure.        |
| `instructions.json`   | The dispatch-time AGENTS.md / CLAUDE.md snapshot, with per-file digests. Written once, never replaced. |
| `draft.md`            | The accepted draft plan (Main's, or the convening agent's), plus a base64 metadata frame.          |
| `<role>-r<round>.json` | One reviewer's report for that round.                                                             |
| `round<round>.md`     | That round's adjudicated plan, plus a base64 adjudication metadata frame.                         |

Round numbers in those names are literally `1` or `2`. Every artifact is verified against the manifest's recorded digest and byte length on load. The `.md` artifacts are **not** plain Markdown: the trailing HTML-comment metadata frame is required exactly, so hand-editing one makes the run unloadable.

Writes are staged to a temporary sibling, fsynced, and installed by exclusive link, with the manifest as the only file ever replaced in place. A crash between writing an artifact and checkpointing the manifest leaves an orphan, and load deterministically adopts exactly one class of orphan at a time rather than inferring a phase from filesystem presence.

### Usage buckets

The manifest records four ledgers, each `{ requests, tokens, cost }`:

- `usage`: the whole-run aggregate, covering planning, every member attempt, and every adjudication turn.
- `plannerUsage`: the planning charge — every assistant message Main completed while it planned, including turns you drove. It is charged when the planning phase closes, whether the draft was accepted or the phase ended on a cancel or failure. An agent-convened run's drafting happened in the caller's own turn, so it adds nothing here.
- member `usage`: per round-member record, accumulated across schema retries rather than overwritten. A two-round reviewer has two records.
- `adjudicatorUsage`: the adjudicator's charge, in either mode.

An attached advisor and every `council-scout` a child spawned are folded into the same bucket as the role that owns them, so the per-role numbers and the aggregate reconcile. Scout spend is captured when the child settles: a member's live pane row counts only the child's own turns while it runs, and the scout charge appears once its result lands.

### Same-session recovery

A run belongs to the session that created it. Its artifacts live in that session's `local://` root, its manifest carries that session id, and storage compares the id on every read and every write. A run survives restarting or reloading the same session, and never crosses to a different one.

Recovery is inert: a manifest found in any unfinished state is normalized to `interrupted` with no phase inferred from artifacts, so a hard crash presents identically to an explicit cancel.

`/council resume` with no id picks the newest **resumable** run, falling back to the newest overall so that "already completed" and the precise refusals stay reachable. An unknown run id lists up to five recent runs with their states and resumability.

Everything terminal is unresumable except `interrupted` and most `failed` runs. The two failures that can never resolve themselves are excluded: a structurally invalid result from a legacy planner child (only runs recorded before Main planning can carry one) and a publication collision.

Resume re-runs preflight against your current configuration and refuses if the run's identity moved. Six things are compared:

| Mismatch               | Message                                              |
| ---------------------- | ------------------------------------------------------ |
| roster                 | the council roster changed since this run started    |
| adjudicator            | the council adjudicator changed                      |
| config                 | council settings changed                             |
| task                   | the task text differs                                |
| repository root        | this is a different repository                       |
| instruction snapshot   | AGENTS.md / CLAUDE.md changed                        |

The roster comparison covers role, order, requested selector, resolved model, effort, advisor flag, served rounds, and the shared brief. The planner is not compared: it is Main, and whoever Main is when a draft lands is the planner. The adjudicator is compared only when either side is delegated: a Main-mode adjudicator on both sides is informational and deliberately absorbed, because it does not change who spends or how the verdict is produced. An agent-convened run whose unassigned adjudicator fell back to Main's model is delegated, so resuming it after switching Main's model is refused as an adjudicator change.

Resume replays rather than re-spends wherever an artifact exists. A persisted draft is read back and revalidated, and the run keeps the planner identity that drafted it. A `/council` run interrupted before its draft was accepted re-enters in-session planning with your current Main as its planner; an agent-convened run with no draft fails with `COUNCIL_PLAN_MISSING`, because only its caller could supply one. A round with an existing `round<round>.md` is skipped entirely, adjudication included. A reviewer that already succeeded is replayed from its report; one that already failed stays failed. Only reviewers that neither succeeded nor failed are relaunched, and a relaunch accumulates `attempts` and `agentIds` rather than resetting them, so the earlier attempt's transcript stays reachable through `history://<agent-id>`.

Manifests recorded before Main planning — drafted by a planner child, with a `planner` advisor flag in their saved config — still load, render in status, cards, and stats, and resume. One that already has its draft resumes with its original planner identity; one without a draft is planned by Main like any other `/council` run.

The resumed run re-promises the same output path; it is never re-slugged.

## Publication and plan review

A successful run publishes exactly one file into the session-local plan root: `local://council-<slug>-plan.md` for a `/council` run, or `local://council-<slug>-brief.md` for an agent-convened one. **A council run creates nothing in your working tree.**

The slug is derived deterministically from your task text, with no model involved: the task is Unicode-normalized, stripped of combining marks, lowercased, split on non-alphanumerics, and rejoined with hyphens one whole word at a time, stopping before the first word that would exceed a 48-character budget. Truncation is therefore word-aligned (the sole exception being a single first word longer than the whole budget, which is hard-cut). A trailing `-plan` or `-brief` is stripped, and an empty or bare-stem result becomes `council`. On collision the budget shrinks to make room for a `-2`, `-3`, … suffix, so the shortened name stays word-aligned.

The `council-` prefix is load-bearing, not cosmetic: your own plan-mode plans are `local://<slug>-plan.md` in the same root, and the plan listing has no provenance check, so an un-namespaced council plan could be mistaken for "the" plan or collide with a same-slug user plan. A publication collision is a terminal, non-resumable council failure. The stem is load-bearing for the same reason at one remove: the listing matches `*plan.md`, so `-brief.md` is the mechanism by which an agent-convened plan stays out of plan review. The manifest's `origin` and its stem must agree, and a manifest where they disagree is refused as corrupt.

**Legacy manifests.** A manifest written before the retarget may still carry `plans/<slug>.md` as its `outputPath`. That path is read-compatible and resolves under the session-local plan root's `plans/` subdirectory, which is created on demand there. It never refers to a repository directory. New runs mint only the namespaced bare filename.

Plan review picks the published plan up through the ordinary plan-file listing over the same `local://` root; there is no separate handoff object. When plan mode is unavailable, the controller says so and points at `/plan-review`. A brief never enters that listing and never reaches plan review.

## TUI surfaces

### The Council pane

While a run is live, a Council pane is docked between the transcript and the pending-message bar. It disappears the moment the run reaches a terminal state. Ordinary user turns stay available throughout, and collapsing the pane does not cancel the run.

Each row is one role, in fixed order: Planner, reviewers in roster order, Adjudicator. Row status is one of queued, waiting, running, retry, succeeded, failed, interrupted; `waiting` specifically means Council is blocked on *you*, not on itself. While the run is `cancelling`, every unsettled row renders as interrupted.

While Main plans, the Planner row shows `running` whenever Main is streaming and `waiting` when Main has handed the conversation back to you, with the hint "Reply to the planner in chat; Council continues once it submits its draft." Its spend is Main's planning spend (see [Planner spend](#planner-spend)), and its advisor marker follows your session's live advisor, as the Adjudicator row's does in Main mode.

One footer row is always reserved, so the pane can never drop content without saying so and the control hints never scroll out of view. It shows the hidden-row count, the expand or collapse key, the scroll hint when the expanded viewport can actually scroll, and `Esc cancel`.

### Keys

- **`Ctrl+O`** (`app.tools.expand`) toggles the Council pane instead of transcript tool output, but only while a run is live *and* its pane is on screen. Everywhere else the global behaviour is unchanged.
- **`Shift+Up` / `Shift+Down`** scroll the pane only when it is expanded and its viewport can actually move. At either extreme the keystroke is not consumed and falls through to `app.message.dequeue`, which shares the `Shift+Up` chord. `PgUp` / `PgDn` scroll an expanded, scrollable pane and are consumed there.
- **`Esc`** cancels the run once Main is idle, ahead of draft preservation and the double-Esc navigation gesture. Once Council has reserved your streaming turn for adjudication it takes Esc first. A planning turn is never reserved: Esc while Main streams during planning interrupts only that turn, and the run keeps waiting for the draft.

`/hotkeys` adds a Council row while a run is live, so the overloads are visible exactly when they apply.

See [Keybindings](./keybindings.md) for the full chord table.

### Live transcript mirroring

When exactly one council child is running in its phase, its turns can be mirrored into the main transcript. That is a delegated adjudicator always, and a review round only when that round launches exactly one reviewer. Two or more concurrent reviewers stay HUD-only, because interleaving them into one linear transcript is unreadable. On a resume where only one reviewer still needs re-running, that reviewer becomes mirrorable even in a multi-reviewer roster. Planning and Main-mode adjudication are never mirrored: Main is not a child, and its turns are already your transcript.

Mirroring is gated by `council.mirrorTranscript` (default `true`), re-read on every snapshot, so toggling it mid-run takes effect immediately.

Mirroring is **live-only**. The mirrored blocks write no session entry: they do not survive a transcript rebuild, a focus switch, or a restart, and they never enter Main's future model context. The durable record is the child's own transcript, which is why each mirrored phase opens with a header card naming `history://<agent-id>`. Durable transcript rebuilding is a separate mechanism and is unaffected by this setting.

### Durable cards and stats

A run's story is told by an append-only sequence of small durable cards, because the session journal has no update operation: kickoff, one round-start and one round-settle per round, a cancel card if cancelled, and one terminal card. Each is keyed for idempotence, capped at 300 characters, and bounded by a per-run ceiling that the terminal card alone is exempt from. The round-settle card matters most when mirroring is suppressed: for a multi-reviewer round it is the only durable statement that the round happened.

The terminal card and the summary card carry a persisted stats projection: per role, its stable label, model, effort, advisor marker, grade, status, attempts, spend, and disposition tally; per run, the state, rounds, reviewers succeeded of total, duration, total spend, and up to eight warnings with the remainder reported as a count. Because the projection is re-derived from the manifest on every rebuild, it contains no live-session-only markers.

### Previewing the UI

`/council demo [scenario]` plays a mock council through the real TUI surfaces so their look can be tuned in Tern and in ANSI terminals. It makes no model calls, bills nothing, and saves nothing: no session entry, no manifest, no file. Its cards are live-only and vanish on the next transcript rebuild. ACP and RPC reply `Council demo is TUI-only.`

| Scenario        | Shows                                                                                                                                                                                                                                                                                       |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `run` (default) | A two-round run animated over about 33 seconds: Main planning (streaming, then waiting on you), round 1 with a provider retry and a failed reviewer, adjudication, the round transition, round 2, publishing, and a `completed-degraded` finish, with kickoff, round, terminal, and summary cards. |
| `still`         | The busiest round-1 frame (running, retrying, failed, queued, and done rows at once), held until you stop it, for layout work.                                                                                                                                                             |
| `consult`       | A `convene` consult card: three reviewers stream progress for about 9 seconds, two answer, one fails.                                                                                                                                                                                      |
| `plan`          | The council plan-approval overlay with its stats header over a mock plan. Any choice or `Esc` only closes it.                                                                                                                                                                             |
| `stop`          | Ends whatever demo is playing and hides its pane.                                                                                                                                                                                                                                           |

While a `run` or `still` demo is on the pane, `Ctrl+O` toggles it and `Esc` (or the native **Cancel**) plays a mock cancellation; clicking a mock reviewer only names the transcript it stands in for. A pane demo refuses to start while a real run is active, and a real run starting stops it.

### In Tern (native rendering)

In a terminal that speaks the Tern Surface Protocol, every council surface is drawn natively rather than as pre-rendered rows:

- **Council pane.** A card in the native dock, after the HUD pills and above the working row. Its head shows the run state, round, a terminal-clocked elapsed time, a warning count, a **Show all** / **Compact** toggle (the same flag as `Ctrl+O`) and a **Cancel** button (the same path as `Esc`). Below that is a reviewer progress bar with the run's spend, then one agent row per role: status, model, effort dot, advisor and round badges, the running tool, and spend. Compact mode lists only unfinished and failed roles, and folds finished ones into the progress label; a failed role shows its error on its own row. Each role's disclosure opens only that role. Clicking a reviewer or a delegated adjudicator opens its read-only transcript (the agent hub, with that agent's viewer on top).
- **Durable cards.** Lifecycle notices are icon rows. The terminal card is a `Council run` card with the stats table: grade, status, role, model, spend, attempts, effort and outcome, grouped by round when rounds differ. Narrow panes drop effort and attempts first. The summary card shows the run facts, toned per-member round badges, a folded findings table, clamped warnings, and one row per role for its report and transcript. Live transcript ids open the transcript when clicked.
- **Plan approval.** The plan-review sheet shows the same stats block above the plan.
- **`convene` tool.** The tool card heads with the task and action. A consult shows one live agent row per reviewer while it runs, and each settled answer folded under its reviewer. A plan result shows the run facts, the brief's path and the plan body.
- **Model Hub.** In the native Roles picker, the roster is a **Council** group, with **Round N** sub-groups, the adjudicator, the rounds chips and the advisor toggles. Each member shows its on/off state, round and provenance badges. Selecting a council row shows a council preview and council actions (assign, enable, pin round, move, rename, unassign, remove), each running the same path as its key. The round chooser is the picker's chip strip.
- **`/hotkeys`.** While a run is live, the native shortcut sheet gains a **Council** group instead of a transcript row.

## ACP and RPC

`/council` is available on both hosts through the shared command handler. `/council config` has no Model Hub to open there, so it prints the current roster plus an editable YAML block for your global config file instead. Every `/council` line reaches an ACP client as an ordinary assistant message chunk and an RPC client as `command_output`.

### ACP

An ACP prompt containing `/council <task>` stays open until the run settles: the turn is held, and `end_turn` is reported only after the terminal command output. `cancel` unblocks the hold immediately, requests Council cancellation (a session-transition cancel while executing, an ordinary cancel otherwise), aborts the session, and finishes the prompt with `cancelled`. Cancel cleanup is bounded; if it times out, the managed session is closed. Session transitions (new, resumed, forked, and extension-driven in-place new sessions) quiesce and release the run's coordinator before the session identity changes.

### RPC

A `/council` prompt response is **held** until the run produces its terminal command output, so a normal completion emits the kickoff and terminal output bytes before exactly one correlated response for the original request.

The hold does **not** occupy the serial input queue. It is a per-prompt response barrier: `handleCommand` produces the correlated response, a background response operation waits for the held completion and emits it, and the dispatcher moves on. Later frames keep being processed and answered while the original prompt response is still pending, so `abort`, `/council cancel`, `new_session`, `switch_session`, `branch`, and `handoff` all continue to work during a paid run.

**Responses may therefore arrive out of request order. Clients must correlate by id.** No Council-specific control frame exists or is needed.

- **Cancellation.** Send `/council cancel` (or `abort`) as an ordinary frame. Its response can overtake the held one, and cancellation is processed before the original prompt response settles.
- **Session transitions.** A transition quiesces the bound coordinator before the session id changes. If quiescence times out, the transition rethrows and the old session identity is preserved rather than half-mutated.
- **Shutdown.** `pi.shutdown()` requests bounded Council quiescence as a pre-drain step (draining first would wait on the very run being ended), then drains the response operations, disposes, and exits. Clean quiescence lets the held completion settle on its own, so terminal command output still precedes the response. If quiescence fails or times out, the failure is recorded, the held barriers are released so shutdown cannot deadlock, owed protocol output is drained, and fatal disposal continues.
- **Stdin EOF.** Side channels are closed, then the accepted serial queue is drained *before* Council is quiesced. A `/council` frame can still be parked behind a slow accepted command when stdin closes; quiescing first would find no run, latch, and then let the drained frame start one whose held response nothing would ever release. Serial drain is bounded (a `/council` prompt responds as soon as it schedules its barrier), so once it returns nothing new can start. Council is then quiesced (abandoning held barriers if it times out), the response operations are drained, and the session is disposed. There is no remaining client obligation after EOF.
- **Teardown failure.** A dispose that rethrows a captured transition failure completes the rest of session teardown first, then exits nonzero. It is reported through the centralized logger; stdout stays pure protocol.

Any future host that calls the shared `/council` handler must install the same session-transition reconciliation and explicitly own its `holdTurn` response semantics.
