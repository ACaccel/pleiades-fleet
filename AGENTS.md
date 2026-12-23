# Pleiades agent guide

Multi-personality Discord bots: TypeScript (strict) on Node 24 (`.nvmrc`), discord.js 14,
MongoDB via Mongoose 9, zod 4, i18next, pino, vitest; ESLint 10 with import-x.
Design: [docs/architecture.md](docs/architecture.md).

## Commands

```
Setup:      bash scripts/setup-env.sh            (runtime, fonts, npm ci, git hooks)
Hooks:      bash scripts/install-hooks.sh        Install: npm run install-lock
Run:        npm run <nijika|tomori|konata|gopher|msg-archive>
Register:   npm run register [<bot>] [-- [--dry-run] [--dev-guild <id>]]
Test:       npm run test   (test:unit | test:int | test:contract | test:i18n | test:tools)
Codegen:    npm run handlers:gen                 (after adding or removing a handler)
Format:     npm run format
Docs:       npm run docs:check                   (links, paths, budgets, twins, agent docs)
Config ref: npm run config:docs                  (regenerates docs/reference/config.md)
All gates:  npm run verify                       (pre-push list; CI adds build:release, gitleaks)
Build:      npm run build:check                  (compiles src/ to a temp dir)
Release:    npm run build:release                (writes .release/)
```

## Directory map

```
src/            layers core persistence infra application handlers plugins bot (architecture)
src/bot/<bot>/  composition root, config.example.json and .env.example of one personality
test/           vitest projects unit, integration, integration-nodb, contract, i18n; fixtures/,
                helpers/, support/; project tools runs tools/**/*.test.ts
tools/          operator tools: migration, archive-benchmark, earthquake-alert caller
scripts/ bin/   setup, gates, codegen, doc checks, release build; release launcher
docs/           human docs; agents/ task docs; reference/ generated; zh-TW/ translations
```

## Glossary

- **Personality** (bot): nijika, tomori, konata, gopher or msg-archive; one Discord
  application and process. **Instance**: its deployed process, `pleiades@<bot>`.
- **Guild**: a Discord server; write guild, never "server". **Hub guild**: the
  `usage.hubGuildId` database that holds fleet-wide ops records.
- **Operator** runs a deployment; **maintainer** owns the repository. "Owner" means
  archive ownership or an **owner doc** (the doc `scripts/doc-owners.json` maps to code).
- **Twin**: the zh-TW translation of a human doc. **Gate**: one check in `npm run verify`.
  **LCM**: the separate project that builds and runs releases.
- **V2 card**: a Components V2 message; **live card**: one redrawn through `CardRefresher`;
  **feature switch**: a per-guild `/settings` toggle on Tomori and Nijika.
- **Footer**: a commit's `BREAKING CHANGE:` footer, which marks an operator action.

## Rules

1. No CJK literals in `src/handlers/`, `src/plugins/`, `src/application/`, `src/bot/`, `src/infra/`; use translator keys (`// i18n-ignore: <reason>` only for non-user-facing text).
2. No `process.env.X` outside [`src/core/config/env.ts`](src/core/config/env.ts).
3. Behaviour changes, bug fixes and every new handler, plugin, public function or repository method come with happy-path and error-path tests; user-facing text exists in `en` and `zh-TW`.
4. Update the owner doc named in [`scripts/doc-owners.json`](scripts/doc-owners.json), both languages of a human doc, `config.example.json` files and, for notable changes, [CHANGELOG.md](CHANGELOG.md) in the same commit; regenerate generated docs, never hand-edit them.

ESLint enforces the layer boundaries in [architecture](docs/architecture.md#layers-and-boundaries).

## Definition of done

- `npm run verify` passes locally; never use `--no-verify`, skip tests or loosen assertions.
- Commits are `<type>(<scope>): <subject>` (`feat|fix|refactor|chore|docs|test`) with a why-body.
- A push to `main` deploys to production through LCM after green CI.
- gitleaks runs in CI and in the pre-commit and pre-push hooks; CodeQL runs only on GitHub. A verified gitleaks false positive goes in `.gitleaksignore` by fingerprint with a reason.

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
| A config field, env var or command list                  | [docs/agents/config-field.md](docs/agents/config-field.md)                                  |
| Removing a command, field or legacy path                 | [docs/agents/retire-legacy.md](docs/agents/retire-legacy.md)                                |
| Deployed instance config or command registration         | [docs/agents/deploy-config.md](docs/agents/deploy-config.md)                                |
| Anything else                                            | [docs/architecture.md](docs/architecture.md) and the owner doc in `scripts/doc-owners.json` |

Nested `AGENTS.md` files load automatically only in some tools; open them explicitly.

## Documentation policy

- One authoritative place per fact; link instead of copying.
- Human docs (README, CONTRIBUTING, SECURITY, `docs/operations.md`, `docs/configuration.md`,
  `docs/guides/`, `tools/**/README.md`) have an English source and a Taiwan Traditional
  Chinese twin with the same headings under `docs/zh-TW/` at the mirrored path
  (`docs/operations.md` -> `docs/zh-TW/operations.md`, `tools/migration/README.md` ->
  `docs/zh-TW/tools/migration/README.md`); only `README.md` -> `README.zh-TW.md`. Line 1
  is the language switcher, line 2 blank. Agent docs (`AGENTS.md`, `docs/agents/`) are English only.
- Human guides describe behaviour, not mechanics. Mechanics go in JSDoc on the owning
  module; invariants future changes must keep go in the nested `AGENTS.md`; costly
  design choices go in [Key Decisions](docs/architecture.md#key-decisions). Feature
  edge cases never go in AGENTS files.
- Line budgets are in [`docs/budgets.json`](docs/budgets.json). Raise a budget only in
  a dedicated `docs(budget): ...` commit that states the reason.
- A new rule must be enforceable by a check, or replace an existing line.
- `npm run docs:drift` (weekly in CI) reports owner docs older than their code.
- The version lives in `package.json`; no Git tags or releases. Record notable changes and
  operator actions under `[Unreleased]` in CHANGELOG.md. Footer rule: a commit that needs an
  operator action states the action and its rollback impact in a `BREAKING CHANGE:` footer.
