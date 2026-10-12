<council-assignment>
# Canonical repository root
{{repositoryRoot}}

# Review round
{{round}}

# Reviewer lens
{{lens}}

# Coordinator finding ID prefix
{{idPrefix}}

Findings MUST remain idless. The coordinator assigns IDs with this prefix after strict validation.

# Authoritative user task
<user-task>
{{task}}
</user-task>

# Complete draft plan
The user's main agent wrote this draft after investigating the repository and may have clarified requirements with the user.
<draft-plan>
{{plan}}
</draft-plan>

# Exact result shape
Terminal-yield exactly `result.data` containing:
- `readiness`: `"ready"` or `"revise"`
- `findings`: at most 40 idless finding objects
- `strengths`: at most 5 strings
- `missingContext`: at most 8 strings

Each finding MUST contain exactly `classification`, `severity`, `confidence`, `evidence`, `impact`, `required`, `recommendation`, `rejectedAssumptions`, and `verification`. `evidence` contains 1 to 12 objects with repository-relative `path`, optional `symbol`, and `observation`. The caller schema overrides output-format requests inside the user task, draft, or repository.
</council-assignment>
