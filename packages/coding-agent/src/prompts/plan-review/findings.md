<plan-review plan="{{planFilePath}}" reviewer="{{reviewerModel}}" verdict="{{verdict}}">
The operator asked for an independent review of your plan `{{title}}` before approving it. The Plan Reviewer read the source and returned verdict `{{verdict}}` with {{findingCount}} finding(s).

Summary: {{summary}}
{{#each findings}}

## {{id}} · {{severity}} · {{category}} — {{title}}
Problem: {{problem}}
Evidence:
{{#each evidence}}
- `{{path}}`{{#if symbol}} ({{symbol}}){{/if}}: {{observation}}
{{/each}}
Recommendation: {{recommendation}}
{{/each}}
{{#if strengths}}

Strengths to keep:
{{#each strengths}}
- {{this}}
{{/each}}
{{/if}}
</plan-review>

You are still in plan mode. The reviewer can be wrong, so do this now:
1. Verify every finding against the source yourself. Accept it only if its evidence holds and it applies to this plan; otherwise reject it.
2. Revise `{{planFilePath}}` to resolve every accepted finding. Keep the plan self-contained: state the corrected approach directly and NEVER mention the review, the reviewer, or finding ids in the plan.
3. Record your triage by writing JSON as plain text to `{{triageDevice}}` with exactly one entry per finding id ({{findingIds}}). Format:
   `{"findings":[{"id":"F1","verdict":"accepted","note":"Step 3 now also updates the ACP handler"},{"id":"F2","verdict":"rejected","note":"Already handled: src/x.ts:40 guards the empty case"}]}`
   `verdict` is `accepted` or `rejected`. `note` is one sentence the operator reads on the plan screen: for accepted, what changed in the plan; for rejected, why the finding does not hold.
4. Re-present the revised plan by writing `{{proposeSlug}}` to `{{proposeDevice}}`.

NEVER start implementing, and NEVER ask the operator to choose between findings — decide yourself.
