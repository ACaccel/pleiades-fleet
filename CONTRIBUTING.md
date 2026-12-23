English | [繁體中文](docs/zh-TW/CONTRIBUTING.md)

# Contributing

How to set up, check and submit a change. [AGENTS.md](AGENTS.md) holds the rules
coding agents follow; [architecture](docs/architecture.md) explains how the layers
fit together.

## Setup

1. Follow the [README quick start](README.md#quick-start) to install the runtime,
   MongoDB and a test bot.
2. Install [gitleaks](https://github.com/gitleaks/gitleaks#installing) 8.19 or later
   on `PATH`: the hooks refuse commits and pushes they cannot scan for secrets.
3. Setup installs the Git hooks. If it reports that it did not (the installer refuses
   to replace custom hooks), review the message and run `bash scripts/install-hooks.sh`;
   the script can be re-run at any time.

| Hook         | Runs                                                                                                        |
| ------------ | ----------------------------------------------------------------------------------------------------------- |
| `pre-commit` | Whitespace check and gitleaks on staged changes, Prettier on staged files, a non-blocking owner-doc warning |
| `commit-msg` | Rejects subjects that are not `<type>(<scope>): <subject>` and [AI attribution](#commits) trailers          |
| `pre-push`   | gitleaks on the pushed commits; every gate (`npm run verify`) before a push to `main`                       |

`npm run install-lock` reinstalls the locked dependencies and `npm run setup` reruns
setup, for example after `.nvmrc` or a font pin changes. `PLEIADES_NODE_PREFIX`
selects another Node prefix for commands (unset it during setup) and
`PLEIADES_FONT_DIR` (absolute) another font directory.

## Checks

`npm run verify` runs every gate in parallel, then the tests with coverage, and fails
when a Vitest project collects no tests. The pre-push hook runs the same list; CI adds
the release build and its own gitleaks scan. Fix the cause of a failure; never skip
hooks, tests or assertions.

| Command                               | Checks                                                                                   |
| ------------------------------------- | ---------------------------------------------------------------------------------------- |
| `npm run typecheck`                   | TypeScript                                                                               |
| `npm run lint`                        | ESLint, including the layer boundaries; any warning fails                                |
| `npm run format:check`                | Prettier; `npm run format` fixes it                                                      |
| `npm run test`                        | Every Vitest project; only loopback connections are allowed, and `.only` fails the run   |
| `npm run test:unit`, `test:int`       | Unit tests; integration tests (in-memory MongoDB) and port-binding tests without one     |
| `npm run test:contract`, `test:i18n`  | Link-preview and LLM provider contracts; translation catalogs and CJK literals in source |
| `npm run test:tools`                  | Tests of the operator tools under `tools/`                                               |
| `npm run docs:check`                  | Links, paths, budgets, twins and language switchers, the agent-doc index                 |
| `npm run knip`, `security`            | Unused files, exports and dependencies; dependency advisories                            |
| `npm run build:check`                 | Compiles `src/` to a temporary directory                                                 |
| `npm run handlers:gen`, `config:docs` | Regenerate the handler registry and the [config reference](docs/reference/config.md)     |

## Making a change

- Keep each change small and focused on one purpose.
- Add or update tests for every behaviour change or bug fix.
- Put user-facing text in both translation catalogs (`en` and `zh-TW`).
- Update the documents that own what you changed in the same commit;
  [`scripts/doc-owners.json`](scripts/doc-owners.json) maps code paths to them.
- Human documents have an English source and a Traditional Chinese twin with the same
  headings, under `docs/zh-TW/` at the mirrored path; the root README's twin is
  `README.zh-TW.md`. Update both. Line 1 of each is the language switcher and line 2
  is blank.
- Line budgets are in [`docs/budgets.json`](docs/budgets.json); raise one only in a
  dedicated `docs(budget): ...` commit that states the reason.
- Record notable user- or operator-visible changes under `[Unreleased]` in
  [CHANGELOG.md](CHANGELOG.md) in the same commit, with the operator actions they need.
- To cut a version, move the `[Unreleased]` entries under a dated `[x.y.z]` heading
  and set `version` in `package.json` in the same commit. There are no Git tags or
  GitHub Releases.

## Commits

- Subjects follow `<type>(<scope>): <subject>` with `feat`, `fix`, `refactor`,
  `chore`, `docs` or `test`, imperative and about 50 characters; the body explains why.
- A commit that needs an operator action states the action and its rollback impact in
  a `BREAKING CHANGE:` footer.
- No AI co-author or "Generated with" trailers.

## Branches and pull requests

- `main` is the only long-lived branch; it blocks deletion and force-pushes. A push to
  `main` deploys to production through [LCM](docs/operations.md#deployment) after its
  CI run passes.
- Small, low-risk, easily verified changes go directly to `main`. Features, refactors,
  risky or multi-step work use a `<type>/<kebab-case-subject>` branch, merged locally
  by squash, or by rebase and fast-forward when its commits are already clean.
- Outside contributors open a pull request and fill in its template.

## Dependency updates

Dependabot opens pull requests only for dependencies with a security advisory; routine
version bumps are done by hand. Run `npm explain <package>` before adding an override.
These majors are coupled to other parts of the stack; before taking one, check whether
the coupled side can move with it:

- `typescript` 7+: a native compiler that ts-node and typescript-eslint must support.
- `@types/node` 25+: must match the Node major in `.nvmrc`.
- `undici`: a security override that must stay on the major discord.js uses, and also
  a direct dependency (the HTTP client's address guard); keep both specs equal, or npm
  refuses the install. Recheck the override on each discord.js upgrade and remove it
  once upstream includes the fix.
- `NotoColorEmoji.ttf`: keep a CBDT build; node-canvas's cairo cannot draw COLRv1
  colour fonts.

## Reporting security issues

Do not open a public issue for a vulnerability; follow [SECURITY.md](SECURITY.md).
