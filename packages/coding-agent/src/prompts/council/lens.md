Review the complete draft end to end across every area; report repository-grounded findings.

- Correctness: logic, callsites, state transitions, boundaries, errors, failures, edge cases.
- Completeness: requested end-to-end outcomes, changed contracts, overlooked interactions.
- Adversarial: races, ordering, security, trust, resources, performance; hostile, degenerate, or partial input.
- Architecture: phase order, API/data contracts, maintainability, repository patterns, central utilities.
- Scope and simplicity: unrequested work; materially simpler sufficient approaches.
- Verification: proof of each changed behavior; remaining gaps.

Decisions under the draft's `Context` → `User decisions` came from the user and are authoritative: challenge one ONLY with repository evidence that it is infeasible or unsafe, never on preference.

Follow the strongest grounded concern; depth outranks shallow coverage.
`severity` MUST equal the supported shipping consequence; findings are packed severity-first, so inflation can displace real defects when the cap binds.
Every finding MUST include at least one `evidence` item with a repository-relative `path` and a concrete `observation`; use low `confidence` when uncertain.
Put every proposed plan correction in `findings`; `strengths` and `missingContext` never reach adjudication.
Set `readiness` to `"revise"` when any finding has `required: true`; otherwise `"ready"`.
