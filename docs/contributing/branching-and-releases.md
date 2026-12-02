# Commits, branching, and releases

## Commit conventions

Follow the [commit protocol](../../AGENTS.md#commit-protocol). Review staged
content for secrets, pass all [quality gates](../../CONTRIBUTING.md#quality-gates),
and confirm green CI after pushing. Never bypass hooks; amend or force-push only with authorization.

## Branching model

| Branch      | Purpose and merge path                                                              |
| ----------- | ----------------------------------------------------------------------------------- |
| `main`      | The only long-lived branch; routine work is committed directly; LCM deploys it      |
| `feature/*` | Optional isolation for large or risky work; branch from and merge into `main` by PR |

`main` blocks deletion and force-pushes. LCM deploys a `main` commit only after its
CI run passes. Optional feature PRs require the full CI gate set.

## Releasing

1. On `main`, review `git log <last-tag>..HEAD`; record every notable change under
   the new version/date and add a fresh empty `[Unreleased]` section above it.
2. Bump the version, commit, and wait for green CI.
3. Tag `vX.Y.Z` on that commit and publish the GitHub Release.

Write changelog entries only at release time: one imperative sentence per notable
change with its commit link:

```markdown
- <Description> ([<7-char hash>](<commit URL>)).
```

Keep entries public-safe and outcome-focused (at most two rendered lines): omit
implementation details, rationale, people, personal services and guild-specific
content. Sanitize rather than drop entries; merge only entries sharing a commit
link. Mark breaking changes and link the operator guide through the README:
`(**breaking** — see [README.md](README.md))`.

## Submitting a PR

For optional large/risky work, run local gates and fill in
the PR template with behavior, validation and rollback. Review the diff/CI, merge
after required checks pass, and delete short-lived branches.
