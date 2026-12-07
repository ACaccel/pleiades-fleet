# Pleiades agent guide

Multi-personality Discord bots: TypeScript (strict) on Node 24 (`.nvmrc`), discord.js 14,
MongoDB via Mongoose 9, zod 4, i18next, pino, vitest; ESLint 10 with import-x; Dependabot opens security-fix PRs only. Design: [docs/architecture.md](docs/architecture.md).

## Commands

```
Setup:      bash scripts/setup-env.sh            Install: npm run install-lock
Run:        npm run <nijika|tomori|konata|gopher|msg-archive>
Register:   npm run register [<bot>] [-- --dry-run] [-- --dev-guild <id>]
Test:       npm run test   (test:unit | test:int | test:contract | test:i18n | test:tools)
Codegen:    npm run handlers:gen                 (after adding or removing a handler)
Format:     npm run format
Docs:       npm run docs:check                   (links, paths, budgets, twins, AGENTS index)
Config ref: npm run config:docs                  (regenerates docs/reference/config.md)
All gates:  npm run verify                       (same list as the pre-push hook and CI)
Release:    npm run build:release               (build:check compiles src/ to a temp dir)
```

## Rules

1. No CJK literals in `src/handlers/`, `src/plugins/`, `src/application/`, `src/bot/`, `src/infra/`; use translator keys (`// i18n-ignore: <reason>` only for non-user-facing text).
2. No `process.env.X` outside [`src/core/config/env.ts`](src/core/config/env.ts).
3. No new handler, plugin, public function or repository method without happy-path and error-path tests.
4. Update the owner doc named in [`scripts/doc-owners.json`](scripts/doc-owners.json) in the same commit, including both language versions of a human doc; regenerate generated docs, never hand-edit them. `CHANGELOG.md` is written only at release.

ESLint enforces the layer boundaries in [architecture](docs/architecture.md#layers-and-boundaries).

## Definition of done

- `npm run verify` passes locally; never use `--no-verify`, skip tests or loosen assertions.
- Behaviour changes and bug fixes have tests; user-facing text exists in `en` and `zh-TW`.
- Owner docs and `config.example.json` files are updated, and operator actions carry a `BREAKING CHANGE:` footer (see playbooks).
- Commit to `main` as `<type>(<scope>): <subject>` (`feat|fix|refactor|chore|docs|test`) with a why-body; use a PR only for large or risky work.
- After pushing, `gh run list --branch main` shows the CI run green; fix red at once.
- gitleaks runs in CI and, when installed, in the pre-push hook; CodeQL runs only on GitHub. A verified gitleaks false positive goes in `.gitleaksignore` by fingerprint with a reason.

## Before editing X, read Y

| Editing                                                  | Read first                                                                                  |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `src/handlers/**`                                        | [src/handlers/AGENTS.md](src/handlers/AGENTS.md)                                            |
| `src/infra/discord/**`, any message or card layout       | [src/infra/discord/AGENTS.md](src/infra/discord/AGENTS.md)                                  |
| `src/plugins/**`                                         | [src/plugins/AGENTS.md](src/plugins/AGENTS.md)                                              |
| `src/persistence/**`, any model or index                 | [src/persistence/AGENTS.md](src/persistence/AGENTS.md)                                      |
| `/settings`, feature switches, `src/core/guild-settings` | [src/application/guild-settings/AGENTS.md](src/application/guild-settings/AGENTS.md)        |
| Message archive, `/archive`, `src/core/archive`          | [src/plugins/message-backup/AGENTS.md](src/plugins/message-backup/AGENTS.md)                |
| Link previews, gallery readers, social feeds             | [src/infra/link-preview/AGENTS.md](src/infra/link-preview/AGENTS.md)                        |
| A config field, env var or command list                  | [docs/playbooks/config-field.md](docs/playbooks/config-field.md)                            |
| Removing a command, field or legacy path                 | [docs/playbooks/retire-legacy.md](docs/playbooks/retire-legacy.md)                          |
| A release or `CHANGELOG.md`                              | [docs/playbooks/release.md](docs/playbooks/release.md)                                      |
| Deployed instance config or command registration         | [docs/playbooks/deploy-config.md](docs/playbooks/deploy-config.md)                          |
| Anything else                                            | [docs/architecture.md](docs/architecture.md) and the owner doc in `scripts/doc-owners.json` |

Nested `AGENTS.md` files load automatically only in some tools; open them explicitly.

## Documentation policy

- One authoritative place per fact; link instead of copying. Human docs (README,
  CONTRIBUTING, SECURITY, `docs/guides`, `docs/ops`, `docs/configuration.md`,
  `tools/*/README.md`) have an English `x.md` and a Taiwan Traditional Chinese twin with
  the same headings: `docs/zh-TW/` mirrors the tree (`docs/ops/x.md` -> `docs/zh-TW/ops/x.md`,
  `tools/migration/README.md` -> `docs/zh-TW/tools/migration/README.md`); only `README.md` -> `README.zh-TW.md`.
  Agent docs are English only.
- Human guides describe behaviour, not mechanics. Mechanics go in JSDoc on the owning
  module; invariants future changes must keep go in the nested `AGENTS.md`. Feature
  edge cases never go in AGENTS files.
- Line budgets are in [`docs/budgets.json`](docs/budgets.json). Raise a budget only in
  a dedicated `docs(budget): ...` commit that states the reason.
- A new rule must be enforceable by a check, or replace an existing line.
- `npm run docs:drift` (weekly in CI) reports owner docs older than their code.
- Upgrade notes live in each release's `CHANGELOG.md` section; commits that need an
  operator action carry a `BREAKING CHANGE:` footer.
