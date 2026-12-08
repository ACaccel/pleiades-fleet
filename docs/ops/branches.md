English | [繁體中文](../zh-TW/ops/branches.md)

# Branches and dependency updates

## Branches

| Branch      | Purpose                                                                                                          |
| ----------- | ---------------------------------------------------------------------------------------------------------------- |
| `main`      | The only long-lived branch; routine work is committed directly; [LCM](https://github.com/ACaccel/LCM) deploys it |
| `feature/*` | Optional for large or risky work; branch from `main` and merge back by PR                                        |

`main` blocks deletion and force-pushes. The pre-push hook runs every gate before a
push to `main`, and LCM deploys a `main` commit only after its CI run passes. A pull
request needs the full CI gate set and a filled-in template.

## No versioned releases

The project has no version numbers, tags, GitHub Releases or changelog: every green
`main` commit is the current release. A commit that needs an operator action carries
a `BREAKING CHANGE:` footer describing the action and its rollback impact; list them
with `git log --grep 'BREAKING CHANGE'`.

## Dependency updates

Dependabot opens pull requests only for dependencies with a security advisory; routine
version bumps are done by hand. These majors are coupled to other parts of the stack; before
taking one, check whether the coupled side can move with it: `typescript` 7+ (native compiler;
ts-node and typescript-eslint must support it), `@types/node` 25+ (must match the Node major in
`.nvmrc`) and `undici` majors (the override must stay on the major discord.js uses).
