English | [繁體中文](docs/zh-TW/CONTRIBUTING.md)

# Contributing

Thank you for helping improve Pleiades. This page explains how to propose a change;
the project rules themselves live in [AGENTS.md](AGENTS.md), which both people and
coding agents follow.

## Before you start

1. Set up the runtime and a test bot with [local setup](docs/ops/local-setup.md).
2. Install the Git hooks once per clone: `bash scripts/install-hooks.sh`.
3. Read [AGENTS.md](AGENTS.md) for the four architectural rules and the
   "before editing X, read Y" table, and [architecture](docs/architecture.md) for
   how the layers fit together.

## Making a change

- Keep each change small and focused on one purpose.
- Add or update tests for every behaviour change or bug fix.
- Put user-facing text in both translation catalogs (`en` and `zh-TW`).
- Update the documentation that owns what you changed in the same commit;
  [`scripts/doc-owners.json`](scripts/doc-owners.json) maps code paths to their
  owner documents. Human documents have an English and a Traditional Chinese
  version (the latter under `docs/zh-TW/`, mirroring the English path; the root
  README's twin is `README.zh-TW.md`); update both.
- Do not edit `CHANGELOG.md`; it is written when a release is cut.

## Checks

Run every gate before committing:

```bash
npm run verify
```

It runs type checks, the release build check, lint, formatting, handler codegen, the
generated config reference check, Knip (full and production), the dependency audit
and the documentation check in parallel, then tests with coverage: the same set as
[`scripts/run-gates.mjs`](scripts/run-gates.mjs) gives the pre-push hook and CI. The pre-push hook also scans the
pushed commits with [gitleaks](https://github.com/gitleaks/gitleaks) when it is
installed. Fix the cause of a failure; never skip hooks, tests or assertions.
`npm run format` fixes formatting.

## Commits and pull requests

- Commit messages follow Conventional Commits: `<type>(<scope>): <subject>`, with
  `feat`, `fix`, `refactor`, `chore`, `docs` or `test`, and a body that explains why.
- Routine work goes directly to `main`; use a pull request for large or risky work.
  See [releasing](docs/ops/releasing.md) for the branch model and releases.
- After pushing, confirm the GitHub CI run is green.

## Reporting security issues

Do not open a public issue for a vulnerability; follow [SECURITY.md](SECURITY.md).
