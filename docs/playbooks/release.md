# Playbook: cut a release

The human overview is [releasing](../ops/releasing.md). Release work happens on
`main` only, with the owner's go-ahead.

1. List commits since the last tag: `git log --oneline $(git describe --tags --abbrev=0)..HEAD`.
2. In `CHANGELOG.md`, move to a new `## [X.Y.Z] - YYYY-MM-DD` section one entry per
   notable commit, grouped under `Added`, `Changed`, `Fixed`, `Removed` or
   `Security`, and leave an empty `## [Unreleased]` above it.
3. Entry format, one imperative sentence of at most two rendered lines:

   ```markdown
   - <Description> ([<7-char hash>](https://github.com/ACaccel/pleiades-fleet/commit/<hash>)).
   ```

   Describe the outcome for a user or operator, not the implementation. Omit people,
   personal services and guild-specific content; sanitize rather than drop. Merge only
   entries that share a commit. Mark operator actions as
   `(**breaking** — see [Upgrade notes](#upgrade-notes-for-xyz))`, where the anchor
   is the version without dots (`1.3.0` → `#upgrade-notes-for-130`).

4. Write the release's `### Upgrade notes for X.Y.Z` subsection in the same changelog section:
   operator actions (config keys, commands to re-register, one-off tools, schema
   versions) and rollback impact, found from commits with a `BREAKING CHANGE:` footer
   or `git log --grep`. Omit the subsection when there is nothing to do.
5. Choose the version by Semantic Versioning (breaking → major, features → minor).
   Bump `version` in `package.json` and `package-lock.json`.
6. Run `npm run verify`, commit as `chore(release): vX.Y.Z`, push and wait for green CI.
7. Tag `vX.Y.Z` on that commit, push the tag and publish the GitHub Release with the
   changelog section.
