English | [繁體中文](local-setup.zh-TW.md)

# Local setup

How to install the development runtime, run a bot and register its commands.
Deployed instances use the [LCM release](deploy.md) instead.

## Prerequisites

- Linux x64 or arm64.
- A bootstrap Node.js 18+ (only for running setup), Conda or Miniforge, and `tar`
  with xz support.
- A development MongoDB for every bot except gopher. Integration tests start their
  own in-memory MongoDB.

## Install

```bash
git clone git@github.com:ACaccel/pleiades-fleet.git
cd pleiades-fleet
CONDA_EXE="$HOME/miniforge3/bin/conda" bash scripts/setup-env.sh
export PATH="$(dirname "$(node scripts/runtime.mjs path)"):$PATH"
```

Setup downloads the Node.js version pinned in [`.nvmrc`](../../.nvmrc) from
nodejs.org, verifies its SHA-256 checksum, installs npm 10.9.2 under `.runtime/`,
runs `npm ci` and checks that Chinese text and colour emoji render. npm scripts
always run through [`scripts/runtime.mjs`](../../scripts/runtime.mjs), which picks
that runtime; the `export` makes the same npm your default in this shell.

- `npm run install-lock` reinstalls locked dependencies; `npm run setup` updates the
  environment.
- `PLEIADES_NODE_PREFIX` selects another Node prefix for commands (unset it during
  setup); `PLEIADES_CONDA_PREFIX` selects another fonts-only Conda prefix.

## Fonts

Conda installs only the chart fonts listed in [`environment.yml`](../../environment.yml)
into `.conda-fonts/`; no font file is committed.

| Package               | File                   | Needed for                                       |
| --------------------- | ---------------------- | ------------------------------------------------ |
| `font-ttf-noto-cjk`   | `NotoSansCJKtc-VF.ttf` | Chart text; required                             |
| `font-ttf-noto-emoji` | `NotoColorEmoji.ttf`   | Colour emoji in charts; optional, text otherwise |

Keep a CBDT build of `NotoColorEmoji.ttf` when upgrading: node-canvas's cairo cannot
draw COLRv1 colour fonts.

## Git hooks

Install once per clone (the installer refuses to replace custom hooks):

```bash
bash scripts/install-hooks.sh
```

| Hook         | Runs                                                                                           |
| ------------ | ---------------------------------------------------------------------------------------------- |
| `pre-commit` | Whitespace check of staged changes, Prettier on staged files, a non-blocking owner-doc warning |
| `commit-msg` | Rejects subjects that are not `<type>(<scope>): <subject>`                                     |
| `pre-push`   | Every quality gate (`npm run verify`'s list) before a push to `main`                           |

The pre-commit Prettier check reads the working-tree version of each staged file.
The owner-doc warning lists documents from
[`scripts/doc-owners.json`](../../scripts/doc-owners.json) when you stage code
without them.

## Configure a bot

```bash
cp src/bot/nijika/config.example.json src/bot/nijika/config.json
```

Create `src/bot/nijika/.env` with `TOKEN`, `CLIENT_ID`, `MONGO_URI` and the keys
your features need; see [configuration](../configuration.md). Both files are
ignored by Git.

## Run

```bash
npm run nijika   # or tomori, konata, gopher, msg-archive
```

## Registering slash commands

Registration is separate from running and deployment.

```bash
npm run register                                     # every bot with config.json and .env
npm run register -- -t nijika --dry-run              # preview names and descriptions
npm run register -- -t nijika --dev-guild <guild_id> # one test guild, applies at once
npm run register -- -t nijika                        # global
```

- Options go after `--`; without it npm consumes them, and the command refuses to
  run. It loads and validates each bot's config as the bot does; with
  `PLEIADES_CONFIG_FILE` set, name the bot with `-t`.
- **Global registration removes guild-scoped commands in every guild.** Add
  `--keep-guild-commands` to keep them, or `--cleanup-guild-commands` to only remove
  them.
- Global changes can take up to an hour to appear.
- Without `-t`, a failing bot does not stop the others, but the command exits
  non-zero and names the failures. `--dev-guild` needs `-t`.
- Tomori and Nijika always register `/settings`.
