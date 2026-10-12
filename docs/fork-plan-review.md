# Plan Reviewer

Fork-only. Before approving a plan, you can hand it to an independent, read-only **Plan Reviewer** subagent. The reviewer checks the plan against the repository and reports findings. The main agent then triages each finding, revises the plan, and proposes it again.

## Flow

1. In plan mode, the agent writes `local://<slug>-plan.md` and proposes it through `xd://propose`. The plan screen opens.
2. Pick **`Validate plan`** (listed right after `Refine plan`), or press **`v`** from anywhere on the plan screen. The footer shows `v validate`.
3. The plan screen closes and the Plan Reviewer starts. It is a normal subagent (bundled agent `plan-reviewer`, tools `read`, `grep`, `glob`, `ast_grep`), so it appears in the pinned subagent HUD, the running badge, and the agent hub. Its transcript is at `history://<agentId>`.
   - It may also spawn read-only `scout` subagents (no other agent) for broad exploration, several in parallel. Scouts run on scout's own model (`@smol` by default) and return inline; the reviewer must re-check every finding's evidence itself. `task.maxRecursionDepth` below `2` removes this.
4. The reviewer returns a verdict (`ready` / `revise` / `rethink`), a summary, findings, and strengths. Findings are sorted by severity (`critical` → `low`) and numbered `F1…Fn`.
   - **No findings:** the plan screen opens again, and its header says no issues were found.
   - **One or more findings:** a `Plan review` card is added to the transcript and the findings go to the main agent as a new turn. The agent must check each finding, revise the plan, record its triage to `xd://triage`, and then propose the plan again through `xd://propose`.
5. When the plan is shown again, the plan screen header summarizes the review. It shows the reviewer model, the verdict, and the counts. Accepted findings (`✓`) show what changed. Rejected findings (`✗`) show why they were rejected. If the agent never recorded a triage, the header says so and lists the findings.
   - A later review attempt that fails or is cancelled does not hide the last completed review: its status line appears under that review's headline.
   - If the plan changes after the review (after the triage, when one was recorded), the header adds `Plan edited since this review — press v to review it again`.

The reviewer also gets:

- the plan's review round
- up to three of your most recent messages in the current branch
- the triage from the previous round

This lets it see what you asked for and what was already decided, so it does not raise the same points again.

## Model: the `planReviewer` role

You assign the reviewer's model in `/model` → **Roles** → **Plan Reviewer** (role id `planReviewer`). The role is listed even when nothing is assigned. You can rename it through `modelTags.planReviewer.name`.

- **Assigned:** the reviewer is pinned to that model.
- **Unassigned:** the reviewer uses `@slow`. The status line then suggests assigning a Plan Reviewer.

## Automatic review: `plan.autoReview`

The `plan.autoReview` setting (Settings → Tasks → Modes → **Auto-Review Plans**, default `false`) starts the review on its own the first time a plan is presented. The plan screen is skipped for that presentation.

The review is skipped when the plan already has a review record or a review in progress in the current plan-mode epoch. It is also skipped when a Council plan is being presented. After one attempt, whether it completed, failed, or was cancelled, the plan screen opens normally. Automatic review never loops.

## Triage: `xd://triage`

The main agent records its triage by writing JSON to `xd://triage`:

```json
{
	"findings": [
		{ "id": "F1", "verdict": "accepted", "note": "Added the migration step to phase 2." },
		{ "id": "F2", "verdict": "rejected", "note": "The cache is already invalidated by the session reset." }
	]
}
```

- The triage applies to the most recent completed review with findings in the current plan-mode epoch.
- Every finding id must appear exactly once.
- `verdict` must be `accepted` or `rejected`.
- `note` must be 1–600 characters after trimming.

The device rejects invalid JSON, missing ids, unknown ids, duplicate ids, bad verdicts, and empty notes, and names each problem it finds. If no review is waiting for triage, it fails with `No plan review is awaiting triage.`

## Cancelling and failures

- **`Esc`** cancels a running review, but only while the main agent is idle. While the main agent is streaming, `Esc` interrupts the main agent first.
- A cancelled or failed review is recorded and shown in a status or error message. The plan screen then opens again and its header shows `Plan review cancelled — press v to run it again` or `Plan review failed: … — press v to retry` (under the last completed review's summary, when there is one).
- Starting a new session (`/new`), switching sessions, or shutting down stops a running review silently and throws away its result.

## Persistence and scope

- Review records are stored in the session as `custom` entries of type `plan-review`, which are never sent to the model. Recording a triage adds an updated copy of the record. Records survive a resume, so the plan screen summary and `xd://triage` keep working after `omp --continue`.
- Records are scoped to the **current plan-mode epoch**: the part of the current branch since plan mode was last entered. After you approve a plan (which leaves plan mode) or exit plan mode, earlier reviews no longer count for headers, triage, or the auto-review gate.
- Plans are matched by their `local://` URL. Other paths are resolved against the session's working directory.
- **TUI only.** ACP, RPC, and print mode have no Plan Reviewer. Their plan-approval flows are unchanged.
