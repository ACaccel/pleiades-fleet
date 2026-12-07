English | [繁體中文](../zh-TW/ops/releasing.md)

# Branches and releases

## Branches

| Branch      | Purpose                                                                                                          |
| ----------- | ---------------------------------------------------------------------------------------------------------------- |
| `main`      | The only long-lived branch; routine work is committed directly; [LCM](https://github.com/ACaccel/LCM) deploys it |
| `feature/*` | Optional for large or risky work; branch from `main` and merge back by PR                                        |

`main` blocks deletion and force-pushes. The pre-push hook runs every gate before a
push to `main`, and LCM deploys a `main` commit only after its CI run passes. A pull
request needs the full CI gate set and a filled-in template.

## Versions and tags

Versions follow [Semantic Versioning](https://semver.org/). A release is a tag
`vX.Y.Z` on a `main` commit plus a GitHub Release; there are no release branches.
`CHANGELOG.md` is written only when a release is cut; upgrade notes live in each release's section.

Dependabot opens pull requests only for dependencies with a security advisory; routine
version bumps are done by hand. These majors are coupled to other parts of the stack; before
taking one, check whether the coupled side can move with it: `typescript` 7+ (native compiler;
ts-node and typescript-eslint must support it), `@types/node` 25+ (must match the Node major in
`.nvmrc`) and `undici` majors (the override must stay on the major discord.js uses).

## Cutting a release

1. Review `git log <last-tag>..HEAD` and write the changelog entries under the new
   version and date, with a fresh empty `[Unreleased]` section above them; the
   [release playbook](../playbooks/release.md) has the entry rules.
2. Put operator actions and rollback impact in the release's `### Upgrade notes for X.Y.Z`
   subsection of the changelog; breaking commits carry a `BREAKING CHANGE:` footer.
3. Bump `version` in `package.json`, commit, push and wait for green CI.
4. Tag `vX.Y.Z` on that commit, push the tag and publish the GitHub Release.
