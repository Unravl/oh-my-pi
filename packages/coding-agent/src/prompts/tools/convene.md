Convene the operator's configured model council: several independently-assigned frontier models that read this repository and answer you.

Every action spends real money on every configured council role. Roster, models, and review rounds are the operator's configuration; you cannot change them.

## Actions

### `consult` — several independent reads on one question
Each active reviewer answers `task` once, in parallel, without seeing the others. You get one prose answer per reviewer plus a `history://` transcript pointer. No draft, no adjudicator, no plan file, nothing durable. Minutes, not seconds. `draft` is rejected for `consult`.

Reviewers disagree on purpose. Reconcile them yourself: weigh the evidence each cites, do not count votes, and NEVER present a reviewer's claim as verified — they are read-only and cannot run anything.

<conditions>
- A decision has 2+ defensible answers and picking wrong is expensive to undo.
- You have a design, migration, or root-cause hypothesis and want it attacked before you build on it.
- You are stuck between readings of unfamiliar code and want independent interpretations.
- The user explicitly asks what the council thinks.
</conditions>

<avoid>
- Anything `read`, `grep`, `glob`, or `lsp` settles. Reviewers only have those same tools.
- Facts, syntax, or library behavior — use `web_search` or read the source.
- Reassurance on a decision you have already made, or rubber-stamping finished work.
- Splitting one decision across several consults. Ask the whole question once.
</avoid>

Write `task` as a decision, not a topic. State the options you see, the constraint that matters, and the files already in play. A bare "what do you think of the auth code" wastes the whole roster.

### `plan` — full council run, adjudicated into one plan
You are the planner. Every reviewer critiques your `draft`, then a delegated adjudicator reconciles their findings into a revised plan, which is returned to you and written to `local://council-<slug>-brief.md`. Ten minutes and up; the most expensive thing you can do.

Before convening, investigate, then resolve open questions with the user (the `ask` tool): reviewers and the adjudicator see only `task` and `draft`, never this conversation. `draft` is REQUIRED — your complete Markdown plan:
- Exactly these ordered H2 headings and no others: `Context`, `Approach`, `Critical files & anchors`, `Verification`, `Assumptions & contingencies`.
- Decision-complete: no TBD, placeholders, or open questions.
- Self-contained: exact paths, symbols, and verification steps.
- Every decision the user made recorded under a `### User decisions` subsection of `Context`; reviewers treat those as authoritative.

An invalid draft is refused before anything is spent; fix the named defect and retry.

This is a **brief for you**, not a plan for the user. It is deliberately excluded from plan review: the operator is never shown an approval screen for it, and it never becomes "the" plan. Read it, judge it, and act — or tell the user what it said.

<conditions>
- The user asked for a council plan without running `/council` themselves.
- A change is large enough that a wrong phase order costs hours, and you want the plan adversarially reviewed before writing code.
</conditions>

<avoid>
- Work you can already scope. A council plan is not a substitute for reading the code.
- Anything already inside a `/council` run — one council run per session.
- Subagents: `plan` is refused below the main session.
</avoid>

## Both actions

- **Read-only reviewers.** Every child gets `read`, `grep`, `glob`, `lsp`, `ast_grep`, plus `task` limited to read-only `council-scout` helpers on its own model. None can run a test or a build, so a finding that needs one is unverified by construction.
- **Advisors.** An agent-convened run attaches NO advisor to any child — not a reviewer, not the adjudicator — whatever `council.advisor.*` says. The `advisor` role is a single shared model, and watching several council children with it would correlate the outputs you convened them to keep independent. The toggles keep applying in full to `/council`.
- **Blocking.** Your turn is held until the run settles. Do not launch one to "check on it later".
- **Configuration refusals are the operator's to fix.** An unassigned roster slot or missing credential refuses before spending anything; report the message rather than retrying.
- **Cancellable.** `Esc` cancels a live `plan` run.
- **Not `xd://council`.** That is the unrelated write device the main session uses during a `/council` run to submit its draft or adjudication. It never starts anything.

<critical>
- MUST have exhausted your own tools first. The council reads the same repository you do.
- MUST state a concrete question or task; the roster's cost is fixed regardless of how little you asked.
- `plan` MUST pass your complete, decision-complete `draft`, with the user's decisions recorded under `Context`; the council reviews your plan, it does not write one.
{{#if autonomous}}
- Convene on your own judgment once the conditions above are met. The operator enabled autonomous convening and does not want to be asked first; asking anyway wastes the turn this was meant to save. Report what it spent once it settles.
{{else}}
- NEVER convene the council on the user's behalf without telling them what it cost.
{{/if}}
- NEVER treat council output as verified: it is read-only opinion about code, and you own the decision.
</critical>
