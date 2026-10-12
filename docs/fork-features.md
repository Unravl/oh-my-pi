# Fork features

This checkout is a private fork of oh-my-pi. Documentation for fork-only behaviour lives in fork-only files so the weekly upstream merge never conflicts on docs. The upstream pages this material extends are listed per section.

Fork-only docs:

- [Council](./council.md) — `/council`, its settings, Model Hub roster, keys, and `xd://council`.
- [Tools › convene](./tools/convene.md) — the agent-facing council tool.
- [Plan Reviewer](./fork-plan-review.md) — `Validate plan` / `v` on the plan screen, the `planReviewer` role, `plan.autoReview`, and `xd://triage`.
- [Loadouts](./fork-loadouts.md) — `/loadout`, `--loadout`, and named, session-frozen bundles of model roles, council, advisor, and compaction settings.
- [Adding a provider (KDL rule tree)](./fork-adding-a-provider.md) — current provider-authoring guide.
- `.omp/rules/council-invariants.md` — always-apply project rule carrying the council code invariants for agents working in this repo.

## InferHub provider

Extends [Providers](./providers.md) and [Environment variables](./environment-variables.md).

| Provider   | Environment variable |
| ---------- | -------------------- |
| `inferhub` | `INFERHUB_API_KEY`   |

`inferhub` is InferHub's OpenAI-compatible model router. Issue or manage a key at `https://inferhub.dev/dashboard/keys`; keys start with `sk-airo-`, and models are addressed as `<upstream>/<model-id>` (for example `cb/glm-5.3` or `ocg/kimi-k3`), with `zai/glm-5.3` as the default. The model list is discovered live from `https://api.inferhub.dev/v1/models`, which requires the key, and usage is billed per token in USDC against a prepaid balance topped up on Solana.

`INFERHUB_API_KEY` is consumed via `getEnvApiKey()` when using the `inferhub` provider: OpenAI-compatible router at `https://api.inferhub.dev/v1`; models are USDC-billed per token against a prepaid balance; `/v1/models` requires the key.

## Settings isolation between running sessions

Overrides [Settings](./settings.md): upstream has interactive and RPC/RPC-UI hosts watch `config.yml`, project settings sources, and `--config` overlays, and hot-reload them. The fork does not start that watcher (`FORK(settings-isolation)` in `packages/coding-agent/src/main.ts`), so a model or role assignment saved by one running omp session does not retarget other sessions that are already open; it applies to instances started afterward. Hand edits to those files likewise reach only new instances. Task/eval dispatch still re-reads persisted settings before resolving a subagent's policy, as upstream does.

## Image describe mode

Extends [Settings › Appearance and terminal](./settings.md#appearance-and-terminal). Replaces upstream's boolean `images.describeForTextModels`; existing configs are migrated on load (`true` → `auto`, `false` → `off`).

```yaml
images:
  describeMode: auto # auto, always, off
```

| Key                   | Type | Default | Notes                                                                  |
| --------------------- | ---- | ------- | ---------------------------------------------------------------------- |
| `images.describeMode` | enum | `auto`  | `auto`, `always`, `off`. Describe attached images via the vision role. |

`auto` describes attached images only when the active model cannot take image input. `always` also describes for vision-capable models and resolves only `modelRoles.vision` (it warns when that role is unset or not vision-capable). `off` never describes. `images.blockImages` wins over every mode. The image stays on the visible user message; the description is injected as a hidden companion.

## Advisor card attribution

Extends [Advisor watchdog](./advisor-watchdog.md).

The transcript card that displays those notes carries the attribution the `<advisory>` element deliberately does not. Its title names the raising advisor's model as `provider/id[@upstream][:effort]`, with the `WATCHDOG.yml` name prepended when the entry is named and the render width fits both. A card that batches notes from several advisors joins their model selectors in the title when they fit, and otherwise titles `N advisors` and labels each note with its own name or model. The label is display-only: it never appears in the agent-facing `<advisory>` bytes, so the primary agent cannot weigh advice by provider.
