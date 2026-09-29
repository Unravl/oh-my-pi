# Adding a provider (KDL rule tree)

Fork-maintained replacement for [Adding a provider](./adding-a-provider.md). The upstream page still describes the retired `CATALOG_PROVIDERS` table and TypeScript `ProviderDefinition` files; providers are now authored as KDL under `packages/catalog/src/compat/rules/`, as described here.

A provider is described in three KDL strata under
`packages/catalog/src/compat/rules/`, plus the one provider fact that stays in
code:

- **Catalog entry and deployment contract** (`providers/<id>.kdl`): one root
  `provider "<id>"` node carrying the catalog entry (`default-model`, `env`,
  `discovery`, optional authored `seed` rows) next to the provider's cascade
  rules — the behavior the host imposes on the wire, plus per-model residue
  that taxonomy cannot express exactly. Declaring `default-model` is what makes
  the file a catalog provider and the id a member of the generated
  `KnownProvider` union.
- **Auth contract** (`auth/<id>.kdl`): display name, env-var fallback, and the
  declarative login/refresh flow that `@oh-my-pi/pi-ai`'s registry engines
  interpret.
- **Shared policy** (`classes/*.kdl`, `taxonomy/*.kdl`, `runtime/behavior.kdl`):
  lineage truths and host heuristics that are not specific to one deployment —
  class membership, families, API routes, quota tiers. Add a provider id here
  only when the policy genuinely belongs to every host serving that lineage
  (usually as an `on "<id>"` list), and never restate what the provider file
  already owns.

`packages/catalog/src/provider-models/descriptors.ts` pairs each compiled
entry with its runtime model-manager factory: one imported factory plus one
`MODEL_MANAGER_FACTORIES` line. `PROVIDER_DESCRIPTORS` and
`DEFAULT_MODEL_PER_PROVIDER` are derived from that map and the compiled
entries; never hand-edit them. A provider without a factory line is silently
invisible to runtime discovery.

The KDL grammar is specified in
`packages/catalog/src/compat/rules/README.md`, and the closed axis vocabulary
in `packages/catalog/src/compat/axes.ts`. Unknown nodes, unknown directives,
and out-of-vocabulary values are compile errors.

**Scope.** This is for a provider that reuses an existing wire API
(`openai-completions`, `anthropic-messages`, `google-generative-ai`, …) — the
common case for gateways and API-key providers, since stream dispatch keys on
`model.api`, not `model.provider`. Adding a _new wire protocol_ (a new
`KnownApi`) is a separate task that also touches `stream.ts` dispatch,
`api-registry.ts`, and the catalog `types.ts`.

## Shape

For the common case, a provider is **one provider file + one auth file + one
factory line**:

1. **Author `rules/providers/<id>.kdl`** with the catalog entry, the host's
   wire axes (dialect, max-token field, reasoning field, capability flags), and
   the class/family/revision/`models` rules that only some rows need. Scope
   guidance: provider scope is the host's wire contract; narrower scopes are
   facts of one upstream lineage.
2. **Author `rules/auth/<id>.kdl`** with a `login "api-key"` (or OAuth/device
   code) flow. Add the id to `rules/auth/_order.kdl` when the flow is loginable
   and visible; providers without a login sort alphabetically after the pinned
   roster.
3. **Add the runtime factory** to `MODEL_MANAGER_FACTORIES` in
   `provider-models/descriptors.ts` and implement it in
   `provider-models/openai-compat.ts` (or `special.ts` for a bespoke one).
   Simple OpenAI-compatible gateways build on
   `createOpenAICompatibleModelManagerOptions`; the factory must return options
   whose `providerId` is the new id.
4. **Regenerate** (`bun run gen:compat`, then `bun run gen:models`) and commit
   the generated artifacts with the KDL.

## Catalog-entry nodes

These are the only nodes the root `provider` node may carry besides cascade
selectors (`class`, `models`) and axis directives. A file with no catalog node
at all is wire-compat only (custom provider ids such as `llama.cpp`) and may
not carry any of them.

| Node                                                                                   | Effect                                                                                                                                                                                                                                                                        |
| -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `default-model "id"`                                                                   | Required for a catalog entry. The preferred model when no explicit selection is made; without it the file is wire-compat only. Must exist in the bundled slice when the provider has one.                                                                                       |
| `env "A" "B"`                                                                          | Ordered runtime API-key fallback list; the first name that resolves wins. This list is also the default generation-time credential list.                                                                                                                                       |
| `allow-unauthenticated #true`                                                          | Runtime creates a model manager even without a valid key. Do not set it when the provider's endpoints reject anonymous requests.                                                                                                                                               |
| `dynamic-models-authoritative #true`                                                   | Successful runtime discovery replaces bundled rows instead of merging into them, and the generator stops resurrecting previous-snapshot rows for the provider.                                                                                                                   |
| `skip-cross-provider-reference-fills #true`                                            | The generator never backfills reasoning/input/limits from same-id rows on other hosts. Use it when this deployment disagrees with the model's upstream home in both directions.                                                                                                 |
| `discovery label="…" [oauth-provider=…] [allow-unauthenticated=#true] { env … }`       | Enrolls the provider in `generate-models.ts` — the only enrollment mechanism. The optional `env` child lists generation-time keys and defaults to the provider `env`. Omit the node entirely for a catalog whose truth is live and should never be frozen into a snapshot.      |
| `seed api="…" base-url="…" bundle=… [precedence="seed"] { model … }`                   | Authors bundled rows for a catalog that cannot be discovered at generation time (credential-scoped rosters, unauthenticated regens, models ahead of upstream catalogs). Every other stratum patches rows; this one creates them.                                               |

`bundle` decides when seed rows enter the bundle: `always` (every
regeneration), `fallback` (only when authoritative catalog discovery did not
succeed), `empty` (only when no other source produced a row).
`precedence="seed"` prepends the rows after the previous-snapshot merge and
cross-provider reference fills, so the authored row wins dedup. Seed model
bodies declare `reasoning`, `input`, `cost`, and `limits`; thinking axes become
the row's explicit `thinking`, wire axes its explicit `compat`, and catalog
axes are rejected because they stay rule-owned.

Both `dynamic-models-authoritative` and the previous-snapshot merge key off
_discovery success_, not off the flag alone: a regeneration without the
provider's credentials fetches nothing, so the flag cannot prune the rows the
committed snapshot already carries, and the roster survives until a run that
can actually reach the endpoint.

## Auth node

`auth "<id>"` has exactly one node per provider. The common flow is:

```kdl
login "api-key" {
	auth-url "https://example.com/"
	instructions "Create or copy an API key from the dashboard"
	prompt "Paste your API key" placeholder="sk-..."
	normalize "strip-bearer"
	validate "models-endpoint" url="https://api.example.com/v1/models"
}
```

`validate` is `chat-completions`, `anthropic-messages`, or `models-endpoint`
with `url=` — pick an endpoint that actually rejects a bad key (an anonymous
200 probe validates nothing). OAuth flows use `login "oauth-code"` or
`"device-code"`, and a fully bespoke flow uses `login "custom" hook="name"`
against the hook tables in `packages/ai/src/registry/hooks`, validated by that
package's `auth-hooks-registry` test.

Top-level properties worth knowing: `env` for the auth-side env fallback
(defaults to the provider entry), `refresh` for token renewal, `store-as` to
persist under another provider id, `callback-port` for the broker callback map,
`paste-code` for pasted-redirect flows, `show-in-login-list #false` to keep a
loginable provider out of the interactive roster, and `available #false` to
hide it from availability checks.

Credentials resolve through the catalog `env` list and the auth policy;
nothing else needs registering. `packages/ai/src/stream.ts` builds its
env-var→provider map straight from the compiled provider entries.

## Regeneration and validation

```sh
bun run gen:compat   # rules/ → packages/catalog/src/compat/{rules.json,provider-ids.ts,auth-ids.ts}
bun run gen:models   # discovery + seeds → packages/catalog/src/models.json
```

`gen:compat` rewrites the compiled rules and the generated id unions and must
be run with the KDL change; `compat-compile.test.ts` fails on any drift.
`gen:models` needs network access for the upstream catalog and, for a keyed
provider, credentials from the generation-time `env` list or the credential
store. Without them discovery is skipped rather than failed: the provider keeps
its seed, previous-snapshot, or stencil-derived rows, and a provider with no
other source simply gets no bundled slice. Both artifacts are committed.

## Gates a new provider must satisfy

- **Compile-time auth gate** — `packages/ai/src/registry/registry.ts` asserts
  `Exclude<KnownProvider, AuthProviderId> extends never`, so every provider
  file that declares `default-model` needs an `auth/<id>.kdl` in the same
  change or `check:types` fails.
- **`compat-conformance.test.ts`** — every `rules/**/*.kdl` file must appear in
  the compiled `rules.json`, and every provider id referenced by cascade,
  taxonomy, or behavior rules must either have a row in `models.json` or be
  listed in `RUNTIME_ONLY_PROVIDERS` with a comment naming the runtime path
  that resolves it.
- **`provider-default-models.test.ts`** — for a provider with a bundled slice,
  `default-model` must be one of its bundled ids.
- **`compat-parity.test.ts`** — every bundled row must re-resolve through the
  cascade to exactly the `compat`/`thinking` values baked into `models.json`. A
  brand-new provider gets no exemption, so any correction the generator cannot
  reproduce must be authored as a rule instead.
- **`descriptors.test.ts`** — each `PROVIDER_DESCRIPTORS` entry must have a
  truthy default model and a factory that preserves `providerId`.

Run the focused suite from `packages/catalog`:

```sh
bun test test/compat-compile.test.ts test/compat-conformance.test.ts test/compat-parity.test.ts \
         test/provider-default-models.test.ts test/descriptors.test.ts
```

plus the package `check` (oxlint, oxfmt, tsgo) before landing.
