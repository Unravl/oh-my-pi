# Loadouts

A loadout is a named bundle of session settings. `/loadout <name>` applies one to the current session and freezes those values there. Other omp processes cannot change them, and edits made inside the session stay session-only.

Definitions are global, stored in `<agentDir>/loadouts.yml` (normally `~/.omp/agent/loadouts.yml`).

## What a loadout sets

Every field is always set.

| Group           | Fields                                                                                                                                                                                                                                                                                            |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Roles & Council | `default`, `smol`, `planReviewer`, `plan`, `task`; each council roster role (`council1`…); the `adjudicator` lead; review rounds; the council advisor toggles (reviewers, adjudicator). A role is a model selector (`provider/id[:thinking]`, `@role`, or a comma list) or explicitly unassigned. |
| Advisor         | advisor on/off; subagent advisors on/off (applies to every subagent spawn); advisor model and thinking (`modelRoles.advisor`).                                                                                                                                                                    |
| Settings        | Compaction Token Limit (`compaction.thresholdTokens`).                                                                                                                                                                                                                                            |

Activation also pins, for the session only, the roles those selectors resolve through and `defaultThinkingLevel`. Pinned roles include aliased roles and the fallback of an unassigned role, such as an unassigned Advisor falling back to `slow`. Resolved models and thinking levels therefore stay fixed too.

## Commands

| Command                        | Effect                                                                                                                          |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| `/loadout`                     | TUI: pick a loadout to activate, create one, or unload. Other modes: show status.                                               |
| `/loadout <name>`              | Activate, and switch the live model to the loadout's Default. Re-activating the active loadout discards its session-only edits. |
| `/loadout off`                 | Unload. Settings return to their pre-loadout values.                                                                            |
| `/loadout list`                | List definitions, with markers for the active and default loadouts.                                                             |
| `/loadout new [name]`          | Create a loadout from the active loadout's current values, or from this session's settings. The TUI opens the form editor.      |
| `/loadout edit <name>`         | Edit or rename in the form editor (TUI only). If the loadout is active here, it is re-applied.                                  |
| `/loadout delete <name>`       | Delete a definition. Sessions using it keep their frozen values.                                                                |
| `/loadout save [name]`         | Save the active loadout's current values (including session-only edits) back to its definition, or to `name`.                   |
| `/loadout default [name\|off]` | Show, set, or clear the loadout that sessions without one start with.                                                           |

`omp --loadout <name>` activates a loadout at startup. In print/json mode, an activation error is also written to stderr.

## Freeze and session-only edits

While a loadout is active:

- Edits to a frozen value from `/model`, `/settings`, `/advisor`, the council roster, `/modelpreset` and similar surfaces apply to this session only. They are never written to `config.yml`. A notice names what changed, and the status-bar tag gains a `*` (`[heavy*]`). `/loadout save` makes the edits the new definition.
- Other omp processes still write `config.yml`, and this session adopts those writes when it saves. Frozen values are unaffected.
- Temporary live-model switches (alt+p, ctrl+p, `/model <id>`, plan-mode transitions) are allowed and do not count as edits.
- When `--loadout` or a default loadout is combined with `--model`, `--smol`, `--slow`, `--plan` or `--advisor`, the loadout's values win. The CLI values return on `/loadout off`.

The active loadout shows in the TUI status bar as an orange `[name]` just before the working directory. Nothing shows when no loadout is active. Non-TUI hosts (RPC) still receive the `loadout` status key (`loadout heavy`, `loadout heavy*`).

## Keyboard

- `~` (Shift+`` ` ``) on an empty composer cycles loadouts: off → first → … → last → off, in `loadouts.yml` order. Each press shows the chip track.
- While a turn runs, the change applies after it ends.
- With no loadouts, `~` types normally. While loadouts exist, a prompt cannot start with a typed `~`: type a space first, or paste it. `~` anywhere after the first character is unaffected.
- If a loadout fails to activate, the next press moves past it.

## Sessions

The tab's loadout state is recorded in the session file. Resuming a session (`omp --continue`, `/resume`) re-applies the recorded state, including session-only edits, even if the definition was later edited or deleted. A session with no recorded state starts with the default loadout, if one is set. The live model switches to the loadout's Default only when the session has no model of its own to restore. `/new` keeps the tab's loadout.

## File format

```yaml
default: heavy # optional
loadouts:
   heavy:
      models:
         default: anthropic/claude-opus-4-5:high
         smol: null
         planReviewer: null
         plan: anthropic/claude-opus-4-5:xhigh
         task: null
         council1: openai-codex/gpt-6.1-sol:xhigh
         adjudicator: null
         advisor: anthropic/claude-sonnet-5-5:medium
      councilMembers:
         - { role: council1, enabled: true }
      councilRounds: 1
      councilAdvisor: { reviewers: false, adjudicator: false }
      advisor: true
      subagentAdvisors: false
      compactionTokenLimit: 100000 # -1 = percentage-based default
```

`models` must list exactly `default`, `smol`, `planReviewer`, `plan`, `task`, every `councilMembers` role, `adjudicator` and `advisor`. Use `null` for unassigned; `default` must be assigned. Names start with a letter and use letters, digits, `_` or `-`. `list`, `new`, `edit`, `delete`, `save`, `default` and `off` are reserved. Invalid entries are listed by `/loadout list` with the reason and cannot be activated. Writes are locked and atomic, so concurrent `/loadout` commands in several tabs do not clobber each other.
