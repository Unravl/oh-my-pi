Review plan `{{title}}` ({{planFilePath}}) for bugs, correctness, completeness, and risk — review round {{round}}.

<plan-review-assignment>
The plan has not been implemented yet. Verify it against the repository at `{{cwd}}` before reporting anything.
{{#if operatorRequests}}

# What the operator asked for
Most recent last. The plan MUST satisfy these requests.
{{#each operatorRequests}}
<operator-request>
{{this}}
</operator-request>
{{/each}}
{{/if}}
{{#if previousTriage}}

# Earlier review round
The plan's author already triaged these findings from a previous review. Confirm each accepted one is actually resolved in the plan below. NEVER re-raise a rejected finding unless you found new evidence that the rejection is wrong, and then say so in `problem`.
{{#each previousTriage}}
- {{id}} ({{verdict}}) {{title}} — {{note}}
{{/each}}
{{/if}}

# Plan under review
<plan path="{{planFilePath}}">
{{planContent}}
</plan>
</plan-review-assignment>
