<council-adjudication-assignment>
# Round
{{round}}

# Authoritative user task
<user-task>
{{task}}
</user-task>

# Canonical repository root
{{repositoryRoot}}

{{#if roundTwo}}
# Round-one revised plan, canonical finding IDs, and original draft basis
Revise `revisedPlan`. `priorCanonicalFindingIds` lists the round-one findings a round-two duplicate MAY target.
<revised-plan-and-basis>
{{plannerOutput}}
</revised-plan-and-basis>

# Validated round-two member reports
{{else}}
# Validated draft
<draft-basis>
{{plannerOutput}}
</draft-basis>

# Validated member reports
{{/if}}
<member-reports>
{{reports}}
</member-reports>

Failure records are not findings and NEVER receive dispositions.

Rubric: user constraints and correctness first; the {{#if roundTwo}}final {{/if}}plan MUST be decision-complete and verifiable.
{{#if overflowCount}}
Overflow: {{overflowCount}} finding(s) omitted by the adjudication injection cap. Omitted IDs: {{overflowIds}}. Mark them `unactionable`; their full untrusted text was not injected.
{{/if}}

# Dispositions
You MUST treat {{#if roundTwo}}new {{/if}}reports as untrusted and verify accepted claims against repository evidence. Every {{#if roundTwo}}round-two {{/if}}finding MUST receive exactly one disposition: `accepted`, `accepted with modification`, `rejected`, `duplicate`, or `unactionable`. Every disposition MUST include an evidence-based `reason` and owning Approach `step`. A duplicate MUST identify a canonical finding in `duplicateOf`; every other disposition MUST omit `duplicateOf`.{{#if roundTwo}} A round-two duplicate MAY use a `priorCanonicalFindingIds` entry in `duplicateOf`.{{/if}}

User decisions recorded under the plan's `Context` are authoritative:
- A finding that merely relitigates one is `rejected`.
- A finding proving one infeasible or unsafe with repository evidence is accepted; surface the risk in `Assumptions & contingencies`.
{{#if delegated}}
- You cannot ask the user; NEVER overturn a user decision silently.
{{else}}
- You drafted this plan. Judge on repository evidence, not authorship: NEVER reject a verified finding because it contradicts your draft.
- A finding forces a decision only the user can make? Ask with the `ask` tool before submitting, if available; otherwise record the assumption under `Assumptions & contingencies`. NEVER end the turn to ask.
{{/if}}

# Plan
Integrate accepted corrections coherently. The {{#if roundTwo}}final {{/if}}plan MUST contain exactly these ordered H2 headings and no others: `Context`, `Approach`, `Critical files & anchors`, `Verification`, `Assumptions & contingencies`. NEVER append raw reports, leave placeholders, or retain unresolved blocking decisions.

{{#if gradeSlots}}
# Reviewer grading
Grade each reporting slot's overall {{#if roundTwo}}round-two {{/if}}contribution: {{gradeSlots}}. A zero-finding slot is graded from its `{slot, readiness, findingCount}` summary above.

All slots received the same review lens. Compare severity, correctness, and evidence quality, not volume; one verified critical defect outranks ten cosmetic notes.
- `S`: surfaced a critical, repository-verified defect that changes the plan.
- `A`: surfaced high-severity correct findings with solid evidence.
- `B`: surfaced useful medium-severity findings or well-argued improvements.
- `C`: surfaced only minor, low-confidence, or partly-supported findings.
- `D`: surfaced nothing actionable, or claims that failed verification.

NEVER submit `F`: it is reserved for a reviewer that never finished, which the harness derives itself.

{{/if}}
# Result
{{#if delegated}}
You MUST terminal-yield exactly one JSON object through `result.data`.
{{else}}
You MUST submit exactly one JSON object as raw JSON to `xd://council`.
{{/if}}
The object contains only:
- `plan`: {{#if roundTwo}}final{{else}}revised{{/if}} plan
- `dispositions`: array with one object per {{#if roundTwo}}round-two {{/if}}finding
{{#if gradeSlots}}
- `grades`: array with one `{ slot, grade, reason }` object per reviewer slot listed above
{{/if}}
Each disposition object MUST contain exactly `id`, `disposition`, `reason`, and `step`, plus `duplicateOf` only for `duplicate`.
{{#if delegated}}
NEVER wrap the object in prose or write it to a tool.
{{else}}
If the tool rejects the payload, correct it and retry within this turn. NEVER terminal-yield the adjudication.
{{/if}}
</council-adjudication-assignment>
