# Local fork: build for easy upstream merges

This checkout is a private fork of `can1357/oh-my-pi`. The owner merges upstream `origin/main` into local `main` every week (skill `update-omp`). Every change you make here MUST keep that merge small and mechanical. These rules extend AGENTS.md; where they conflict for local-feature work, these win.

## Where code goes

- **Upstream-owned file** = exists in `origin/main` (`git cat-file -e origin/main:<path>`). **Local-only file** = does not. Local-only files never conflict.
- New code goes in local-only files. Local logic for upstream `X.ts` lives in `X.fork.ts` beside it (KDL: `X.fork.kdl`). Whole features get their own files/dirs (e.g. `packages/coding-agent/src/council/`).
- Upstream-owned files get **thin hooks only**: an import plus a call, spread, registration, or delegate into the fork module. Put hooks at stable anchors (after the imports, end of a list/object/switch, start or end of a method), not mid-body in code upstream churns.
- NEVER rename, reorder, reformat, re-indent, re-comment, or "clean up" upstream code. Every touched upstream line is a future conflict.
- Prefer wrapping/decorating over editing upstream expressions, and optional params/fields over signature changes.
- Extend upstream types with `declare module "./X"` in `X.fork.ts`; added fields MUST be optional so upstream code and tests still compile. The augmentation file must be reachable in every program: the upstream file (or its fork module) imports it (`import "./X.fork";`).

## Marking

- Precede every non-import local hunk in an upstream-owned TS/KDL file with `// FORK(<id>): <why>` (a single-line hunk may use a trailing `// FORK(<id>)`). Markdown docs: `<!-- FORK(<id>) -->`. Prompt `.md` files rendered to models: no marker.
- Reuse existing ids (`git grep -ho 'FORK([a-z0-9-]*)' | sort -u`): `council`, `inferhub`, `irc`, `live-timeout`, `advisor-marker`, `image-describe`, `subagent-badge`, `stream-healing`, `gpt-6-seeds`, `grok-4-7`, … New feature → new kebab-case id.

## Docs, tests, generated files

- Local-feature docs go in local-only docs (`docs/council.md`, `docs/fork-*.md`). Do not edit upstream docs, README.md, AGENTS.md, or CHANGELOGs for local features. Agent rules for this fork go in `.omp/RULES.md` or `.omp/rules/*.md`.
- Do not modify upstream tests. Do not add tests for local features unless asked; verify with typecheck and a smoke run instead.
- Model/provider policy for local work goes in local-only KDL (`*.fork.kdl`, `providers/<local>.kdl`). Never hand-edit `models.json` / `rules.json`.
- A fix to upstream behavior: keep it a minimal marked hunk, and suggest upstreaming it so the fork copy can be deleted.

## Before you finish

Run `bun ~/.omp/agent/skills/update-omp/scripts/update.ts audit`. Your change must not add unmarked hunks to upstream-owned files or grow their local line count more than the hooks require.
