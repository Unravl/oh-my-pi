{{assignment}}

<council-adjudication-repair>
{{#if delegated}}
Your prior attempt did not yield a valid adjudication. You MUST terminal-yield exactly one corrected JSON adjudication now.
{{else}}
Your prior turn ended without a valid `xd://council` payload. You MUST submit exactly one corrected JSON adjudication to `xd://council` now, within this turn.
{{/if}}
</council-adjudication-repair>
