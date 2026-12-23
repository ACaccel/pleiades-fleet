English | [繁體中文](README.zh-TW.md)

# Pleiades

A multi-personality Discord bot framework built with TypeScript, discord.js and MongoDB.
Each bot runs as its own process and composes its features from a shared plugin
system, with English and Traditional Chinese replies throughout.

- **Use it:** tomori (shown in Discord as 初華黑大將軍) is public; [add it to your server](https://discord.com/oauth2/authorize?client_id=892391543061770291)
  and run `/help` to see its features.
- **Self-host:** run any of the bots yourself, each as its own Discord application.

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/node-24-brightgreen)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-blue)](tsconfig.json)

## Bots

| Bot           | Run                   | Required environment              | Role                                                                                       |
| ------------- | --------------------- | --------------------------------- | ------------------------------------------------------------------------------------------ |
| `nijika`      | `npm run nijika`      | `TOKEN`, `CLIENT_ID`, `MONGO_URI` | Community bot: server settings, previews, feeds, events, earthquake alerts, `/db`          |
| `tomori`      | `npm run tomori`      | `TOKEN`, `CLIENT_ID`, `MONGO_URI` | Community bot like nijika, without `/db`                                                   |
| `konata`      | `npm run konata`      | `TOKEN`, `CLIENT_ID`, `MONGO_URI` | LLM chat for whitelisted users and a local notification relay                              |
| `gopher`      | `npm run gopher`      | `TOKEN`, `CLIENT_ID`              | Self-hosted LLM auto-replies and daily avatar/nickname sync; no database                   |
| `msg-archive` | `npm run msg-archive` | `TOKEN`, `CLIENT_ID`, `MONGO_URI` | The only [message archive](docs/guides/message-archive.md) writer; exposes only `/archive` |

A bot exposes only the commands listed in its `config.json`. `/help` shows the
automatic features the server has on (link previews, the gallery reader, auto replies
and more) and what a member may run, with admin-only paths hidden. Command names are English; Discord shows
their descriptions in English or Traditional Chinese to match each member's client, and
replies follow the server's language.

## Features

- **Server settings.** Tomori and Nijika's private [`/settings`](docs/guides/settings.md) panel lets each server manage its features, channels, language and time zone, and optionally rotate its name and icon.
- **Moderation.** `/vote timeout` button votes with timeouts or message bans, and [thread moderation](docs/guides/thread-moderation.md) with vote bans and DM-reviewed delegates.
- **Announcements.** [`/announce`](docs/guides/announcements.md) previews, publishes or schedules card announcements with an optional image and role ping.
- **Community tools.** Giveaways, activities and roll calls, temporary and self-service roles, MEE6 level roles and leaderboards, [daily fun readings](docs/guides/fun-readings.md), and per-server bot [personas](docs/guides/settings.md#personas) for `/change_avatar`.
- **Automatic replies.** Keyword, random, dice and special-reaction replies; members add them with `/reply add`, and `/reply list` opens a private panel where everyone browses all replies and deletes their own (managers can delete any).
- **Social media.** Previews for X, Facebook, Threads, Instagram, Reddit, Bilibili, Pixiv and Bahamut links, gallery readers in age-restricted channels, and `/feed` subscriptions to X, Bahamut and YouTube with keyword filters.
- **LLM chat.** OpenAI, Anthropic, Gemini and xAI chat with per-model allowlists and usage limits through `/ai`.
- **Message archive.** Live capture, resumable full backups and an optional periodic schedule, controlled through `/archive`.
- **Activity reports.** [`/traffic`](docs/guides/message-archive.md#activity-reports) dashboards built from the archive and filtered by channel visibility.
- **Event mirroring.** Message edits, deletions and role changes posted to an event channel, with deleted attachments kept.
- **Earthquake alerts.** Early warnings from a local caller and Central Weather Administration (CWA) earthquake reports on Nijika and Tomori, opt-in per server in `/settings`.
- **Operator tools.** Read-only `/db` inspection, konata's notification relay API, command logs and `/bug_report` tickets.

## Quick start

From a clean checkout to a running bot on Linux.

### Prerequisites

- Linux x64 or arm64, a bootstrap Node.js 18+ (only to run setup) and `tar` with xz support.
- Network access to nodejs.org, github.com, raw.githubusercontent.com,
  registry.npmjs.org and fastdl.mongodb.org.
- A MongoDB server for every bot except gopher (see [MongoDB](#mongodb)).
- A C/C++ toolchain, Python 3 and the cairo and pango development headers, only when
  no prebuilt `canvas` binary exists for your platform
  ([node-canvas build requirements](https://github.com/Automattic/node-canvas#compiling)).

### Install

```bash
git clone https://github.com/ACaccel/pleiades-fleet.git
cd pleiades-fleet
bash scripts/setup-env.sh
export PATH="$(dirname "$(node scripts/runtime.mjs path)"):$PATH"
```

Setup downloads the Node.js version pinned in [`.nvmrc`](.nvmrc) into `.runtime/`
and the chart fonts into `.fonts/`, verifying each SHA-256 checksum, then runs
`npm ci` and checks that Chinese text and colour emoji render. `npm ci` also
downloads a `mongod` binary for the integration tests and a prebuilt `canvas`
binary, which falls back to a native build. In a Git checkout setup also installs the
[Git hooks](CONTRIBUTING.md#setup). npm scripts always use the pinned runtime; the
`export` makes it your `node` and `npm` in this shell.

### MongoDB

Use an existing server, or install the pinned MongoDB with Conda (`conda` on `PATH`
or `CONDA_EXE` set) and start it in another terminal:

```bash
bash scripts/setup-mongo.sh "$HOME/.local/pleiades-mongo"
mkdir -p "$HOME/.local/pleiades-mongo-data"
"$HOME/.local/pleiades-mongo/bin/mongod" --dbpath "$HOME/.local/pleiades-mongo-data" --bind_ip 127.0.0.1
```

Point the bot at the server without naming a database, for example
`MONGO_URI=mongodb://127.0.0.1:27017/`: each guild gets its own database.

### Discord application

Create one application per bot in the
[Discord Developer Portal](https://discord.com/developers/applications). `CLIENT_ID`
is the application ID and `TOKEN` comes from the Bot page.

- Enable the privileged gateway intents on the Bot page: Server Members and Message
  Content for every bot, plus Presence for nijika, tomori and msg-archive. Without
  them login fails with `Used disallowed intents`.
- Invite each bot with the `bot` and `applications.commands` scopes and the
  permissions its features need.

### Configure and run

```bash
cp src/bot/nijika/config.example.json src/bot/nijika/config.json
cp src/bot/nijika/.env.example src/bot/nijika/.env
```

Fill in your Discord IDs and commands in `config.json`, and `TOKEN`, `CLIENT_ID` and
`MONGO_URI` in `.env`; Git ignores both files. Other settings are in
[configuration](docs/configuration.md).

```bash
npm run register nijika -- --dry-run                # preview the commands
npm run register nijika -- --dev-guild <guild_id>   # register in one test guild
npm run nijika                                      # or tomori, konata, gopher, msg-archive
```

Global registration and its options are in
[operations](docs/operations.md#registering-slash-commands).

## Documentation

### Use the bots in a server

| Need                                       | Document                                              |
| ------------------------------------------ | ----------------------------------------------------- |
| Manage a server with `/settings`           | [Server settings](docs/guides/settings.md)            |
| Moderate threads                           | [Thread moderation](docs/guides/thread-moderation.md) |
| Publish announcements                      | [Announcements](docs/guides/announcements.md)         |
| Use the archive, `/archive` and `/traffic` | [Message archive](docs/guides/message-archive.md)     |
| Understand `/fun gay` readings             | [Daily fun readings](docs/guides/fun-readings.md)     |

### Self-host and operate

| Need                                         | Document                                                   |
| -------------------------------------------- | ---------------------------------------------------------- |
| Configure a bot                              | [Configuration](docs/configuration.md)                     |
| Deploy, monitor, recover or rebuild          | [Operations](docs/operations.md)                           |
| Send notifications from another host service | [Notification relay](docs/guides/notification-relay.md)    |
| Move to another host                         | [Migration runbook](tools/migration/README.md)             |
| Send earthquake alerts from Windows          | [Windows caller](tools/earthquake-alert/windows/README.md) |
| See what changed and what operators must do  | [Changelog](CHANGELOG.md)                                  |

### Contribute

| Need                             | Document                                                |
| -------------------------------- | ------------------------------------------------------- |
| Set up, check and submit changes | [Contributing](CONTRIBUTING.md)                         |
| Understand the design            | [Architecture](docs/architecture.md)                    |
| Measure archive performance      | [Archive benchmarks](tools/archive-benchmark/README.md) |

## Contributing and security

See [CONTRIBUTING.md](CONTRIBUTING.md). Report vulnerabilities privately as described
in [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE).
