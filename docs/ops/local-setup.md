English | [繁體中文](../zh-TW/ops/local-setup.md)

# Local setup

How to install the development runtime, run a bot and register its commands.
Deployed instances use the release built by [LCM](https://github.com/ACaccel/LCM), a separate deployment project; see [deployment](deploy.md).

## Prerequisites

- Linux x64 or arm64.
- A bootstrap Node.js 18+ (only for running setup) and `tar` with xz support.
- A development MongoDB for every bot except gopher. Integration tests start their
  own in-memory MongoDB.

## Install

```bash
git clone git@github.com:ACaccel/pleiades-fleet.git
cd pleiades-fleet
bash scripts/setup-env.sh
export PATH="$(dirname "$(node scripts/runtime.mjs path)"):$PATH"
```

Setup downloads the [chart fonts](#fonts) and the Node.js version pinned in [`.nvmrc`](../../.nvmrc) from
nodejs.org, verifies their SHA-256 checksums, installs npm 10.9.2 under `.runtime/`, removes runtimes it
installed for an earlier pin (unless `.runtime` is a symlink or a process still runs from one), runs `npm ci`
and checks that Chinese text and colour emoji render. npm scripts always run through
[`scripts/runtime.mjs`](../../scripts/runtime.mjs), which picks that runtime; the `export` makes the same npm
your default in this shell.

- `npm run install-lock` reinstalls locked dependencies; `npm run setup` updates the
  environment.
- `PLEIADES_NODE_PREFIX` selects another Node prefix for commands (unset it during setup);
  `PLEIADES_FONT_DIR` (absolute) selects another font directory.

## Fonts

[`scripts/setup-fonts.mjs`](../../scripts/setup-fonts.mjs) downloads the chart fonts from pinned GitHub
releases into `.fonts/` and checks each SHA-256; no font file is committed. A checkout set up before
`.fonts/` keeps using `.conda-fonts/fonts` until setup runs again.

| Release                | File                   | Needed for                                       |
| ---------------------- | ---------------------- | ------------------------------------------------ |
| Noto Sans CJK 2.004    | `NotoSansCJKtc-VF.ttf` | Chart text; required                             |
| Noto Color Emoji 2.034 | `NotoColorEmoji.ttf`   | Colour emoji in charts; optional, text otherwise |

Keep a CBDT build of `NotoColorEmoji.ttf` when upgrading: node-canvas's cairo cannot draw COLRv1 colour fonts.

## Git hooks

Install once per clone (the installer refuses to replace custom hooks):

```bash
bash scripts/install-hooks.sh
```

| Hook         | Runs                                                                                                           |
| ------------ | -------------------------------------------------------------------------------------------------------------- |
| `pre-commit` | Whitespace check of staged changes, Prettier on staged files, a non-blocking owner-doc warning                 |
| `commit-msg` | Rejects subjects that are not `<type>(<scope>): <subject>`                                                     |
| `pre-push`   | gitleaks on the pushed commits (when installed); every quality gate (`npm run verify`) before a push to `main` |

The pre-commit Prettier check reads the working-tree version of each staged file. The owner-doc warning
lists documents from [`scripts/doc-owners.json`](../../scripts/doc-owners.json) when you stage code without them.

## Discord application setup

Create one application per bot in the [Discord Developer Portal](https://discord.com/developers/applications).
`CLIENT_ID` is the application ID and `TOKEN` comes from the Bot page.

- Enable the privileged gateway intents on the Bot page: Server Members and Message Content for every
  bot, plus Presence for the guild-observer bots (nijika, tomori, msg-archive). Without them login
  fails with `Used disallowed intents`.
- Invite each bot with the `bot` and `applications.commands` scopes and the permissions its features need.

## Configure a bot

```bash
cp src/bot/nijika/config.example.json src/bot/nijika/config.json
```

Create `src/bot/nijika/.env` with `TOKEN`, `CLIENT_ID`, `MONGO_URI` and the keys your features need; see
[configuration](../configuration.md). Both files are ignored by Git.

## Run

```bash
npm run nijika   # or tomori, konata, gopher, msg-archive
```

## Registering slash commands

Registration is separate from running and deployment.

```bash
npm run register                                     # every bot with config.json and .env
npm run register nijika -- --dry-run                 # preview names and descriptions
npm run register nijika -- --dev-guild <guild_id>    # one test guild, applies at once
npm run register nijika                              # global
```

- The bot name needs no `--`; options go after `--`, or npm consumes them and the
  command refuses to run. It loads and validates each bot's config as the bot does;
  with `PLEIADES_CONFIG_FILE` set, name the bot.
- **Global registration removes guild-scoped commands in every guild.** Add
  `--keep-guild-commands` to keep them, or `--cleanup-guild-commands` to only remove them.
- Global changes can take up to an hour to appear.
- Without a bot name, a failing bot does not stop the others, but the command exits
  non-zero and names the failures. `--dev-guild` needs a bot name.
- Tomori and Nijika always register `/settings`.
