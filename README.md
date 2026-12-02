# Pleiades

A multi-personality Discord bot framework built with TypeScript, discord.js and MongoDB.
Each bot runs as its own process and composes its features from a shared plugin
system, with English and Traditional Chinese replies throughout.

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/node-24.22.1-brightgreen)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-blue)](tsconfig.strict.json)

## Bots

Each bot is a composition root under [`src/bot/<bot>/`](src/bot/) that extends the
shared `BaseBot` and registers its own plugins and services.

| Bot           | Run                   | Required environment              | What the implementation wires                                                                                                                                                                                                                                                                              |
| ------------- | --------------------- | --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `nijika`      | `npm run nijika`      | `TOKEN`, `CLIENT_ID`, `MONGO_URI` | Automatic replies, event mirroring, social-link previews, giveaways, activities and temporary roles, plus social-feed polling with its platform registry, an optional loopback [earthquake early-warning API](docs/configuration.md#early-warning-api) and CWA earthquake reports (optional `CWA_API_KEY`) |
| `tomori`      | `npm run tomori`      | `TOKEN`, `CLIENT_ID`, `MONGO_URI` | Automatic replies, event mirroring, social-link previews, giveaways, activities and temporary roles, plus social-feed polling and optional earthquake early warnings/CWA reports; earthquake delivery starts off and is configured per server in `/settings`                                               |
| `konata`      | `npm run konata`      | `TOKEN`, `CLIENT_ID`, `MONGO_URI` | LLM chat for whitelisted users (a mention starts a session, a reply continues it), an online presence and an optional loopback [notification relay API](docs/configuration.md#notification-relay-api); the guild-join listener is off                                                                      |
| `gopher`      | `npm run gopher`      | `TOKEN`, `CLIENT_ID`              | Self-hosted LLM auto-replies and daily avatar/nickname sync; no database. [Endpoint changes](docs/configuration.md#gopher-llm-endpoint) take effect after a restart                                                                                                                                        |
| `msg-archive` | `npm run msg-archive` | `TOKEN`, `CLIENT_ID`, `MONGO_URI` | The only [message archive](docs/message-archive.md) writer: live capture, periodic and full backups, and archive control; it exposes exactly `/archive`                                                                                                                                                    |

Event mirroring posts message edits, deletions and role changes to a guild's event
channel as cards in the guild's language that ping nobody (a deletion shows the
images it carried, uploaded from the bot's archived copies so they still load after
Discord purges the originals), and keeps deleted attachments through an attachment
cache. LLM providers and Nijika/Tomori's [earthquake feeds](docs/configuration.md#earthquake-alerts-and-reports)
need their own keys; see
[environment variables](docs/configuration.md#environment-variables).

Every bot shares the framework capabilities:

- Any registered slash command can be enabled per bot through its command list,
  except on msg-archive, which always exposes exactly `/archive`. A command that
  depends on a service the bot does not wire cannot run there; `/archive`, for
  example, needs msg-archive's archive control.
- [Thread moderation](docs/thread-moderation.md) is a per-bot option that requires
  MongoDB.
- Replies are localized in English or Traditional Chinese, selected per bot.

## Features

- **Tomori and Nijika server settings.** A private [`/settings` panel](docs/tomori-settings.md)
  in tabs, with a status mark per feature, a "needs attention" list, manager/role/everyone
  editing, form-based scope/destination controls, server language/time zone, individual
  entertainment switches/cooldowns, moderation-vote parameters, announcement publisher roles,
  automatic replies and social previews. Tomori also has opt-in earthquake warnings/reports,
  a destination channel and an optional warning role. Each form saves on submit with undo, conflict detection and bounded
  configuration history; `/settings feature` jumps straight to one feature.

- **Slash commands and components.** Commands, context menus, buttons, modals and
  select menus, with shared [state-based embed colors](docs/architecture.md#discord-presentation-colors).
- **LLM integration.** Chat through OpenAI, Anthropic, Gemini and xAI, with the
  user whitelist and settings managed through `/ai`, configurable
  [model and usage limits](docs/configuration.md#ai-models-and-usage-limits),
  and self-hosted auto-replies.
- **Moderation.** [Temporary moderation](docs/contributing/operations.md#temporary-moderation)
  through `/ban_user` button votes that survive restarts, with a fixed or
  activity-based threshold, a Discord timeout or, for members a timeout cannot
  reach (such as server admins), a bot-enforced message ban with automatic reply
  suppression, and
  [thread moderation](docs/thread-moderation.md) with paginated ban lists,
  member-initiated vote bans that expire after a set length, delegated
  management approved by DM by each server's managers or chosen reviewers and
  deletion of attributable bot replies.
- **Announcements.** Tomori and Nijika's [`/announce`](docs/announcements.md) lets
  staff and configured publisher roles write a Components V2 announcement with an
  optional image and role ping, preview it privately, publish it now or schedule it
  up to 30 days ahead, and edit, reschedule or delete it later. Scheduled posts
  survive restarts.
- **Community tools.** Giveaways, activities, temporary notification roles,
  role-claim messages, level roles and restaurant picks. `/give_score` (also a
  message menu) and `/gay` give daily readings in the bot's configured time zone, with member and
  pair options and mention-safe replies. [`/gay`](docs/fun-readings.md) optionally uses archived
  activity and mutual interactions, with bounded queries and stored daily results.
  The message score menu links the original text, collapsing whitespace and truncating
  previews to 100 characters (including `…`, without splitting emoji). Markdown is
  escaped; messages without text use a localized message label.
- **Social media.** Rich previews for shared links and per-channel subscriptions to
  social feeds. X links and subscriptions use custom cards showing every photo,
  video and GIF (GIFs loop through an optional conversion service), a proxy for a
  lone playable video, and bounded video uploads otherwise.
  Facebook uses custom cards with truncated text, complete image galleries,
  video uploads and engagement counts when available; the title links to the post,
  and failed video delivery falls back to a link. Threads also renders custom
  cards and video uploads from validated proxy metadata, without relying on
  Discord to expand a proxy URL. Custom cards are wide Components V2 cards with
  all post information above the media. nhentai, wnacg and E-Hentai links in
  age-restricted channels open a paged reader with prefetched pages.
  Pixiv artwork previews are available with an operator-configured proxy list. See
  [preview configuration](docs/configuration.md#social-previews-and-feeds) for setup.
- **Message archive.** msg-archive captures messages, edits (up to 50 previous
  versions), deletions and complete reaction memberships. Administrators run a
  resumable [full backup](docs/message-archive.md#full-backup) after one
  confirmation, check status and set the
  [periodic schedule](docs/message-archive.md#periodic-schedule) (disabled by
  default) from the guild's debug channel.
- **Activity reports.** Any bot can enable the read-only
  [`/traffic` dashboards](docs/message-archive.md#activity-reports) on the archive:
  one Components V2 message with the dashboard images (two for the activity reports)
  and jump buttons for the top messages, public unless requested otherwise.
- **Database inspection.** Nijika's admins browse any guild database read-only
  with [`/db`](docs/configuration.md#database-inspection): statistics, fields,
  filtered pages and single documents, with every option offered as a list.
- **Earthquake early warnings.** Nijika and Tomori's optional loopback
  [HTTP API](docs/configuration.md#early-warning-api) receives alerts from the
  地牛Wake Up! desktop app through a [Windows caller script](tools/earthquake-alert/windows/README.md)
  and posts one plain-text line and one card per quake, both edited as the CWA
  updates it; the line pings the guild's role from a configurable local intensity
  (default 4). Tomori delivery requires per-server opt-in in `/settings`; CWA
  reports are cards that never mention anyone.
- **Notification relay.** Konata's optional loopback
  [HTTP API](docs/configuration.md#notification-relay-api) lets a local service,
  such as a deployment controller, post a progress card and keep editing it.
- **Command logs.** Compact debug-channel cards show the full command name,
  user and channel mentions (which never ping), and execution time. See
  [configuration](docs/configuration.md#common-bot-settings).

## Requirements

- Linux x64 or arm64, an existing Node.js with built-in `fetch` for bootstrap,
  Conda / Miniforge, and `tar` with xz support.
  [`scripts/setup-env.sh`](scripts/setup-env.sh) downloads the Node.js version in
  [`.nvmrc`](.nvmrc) directly from the official site, verifies SHA-256, and installs
  npm 10.9.2 under `.runtime/`. Conda supplies only CJK and colour emoji fonts in
  `.conda-fonts/`. Setup installs locked npm dependencies and verifies actual font
  rendering; see [local setup](docs/contributing/local-setup.md#prerequisites).
- MongoDB for every bot except gopher. Integration tests use an in-memory server.
- A Discord application per bot, plus provider API keys for the features you enable.

## Quick start

```bash
git clone https://github.com/ACaccel/pleiades-fleet.git
cd pleiades-fleet
CONDA_EXE="$HOME/miniforge3/bin/conda" bash scripts/setup-env.sh
export PATH="$(dirname "$(node scripts/runtime.mjs path)"):$PATH"
cp src/bot/nijika/config.example.json src/bot/nijika/config.json
```

Edit `config.json` with your Discord IDs and the commands to expose, removing
unused placeholder entries. Create `src/bot/nijika/.env` with `TOKEN`, `CLIENT_ID`
and `MONGO_URI`. Keep both files out of version control. The
[configuration reference](docs/configuration.md) covers the other bots, every
environment variable and each feature's settings.

```bash
npm run register -t nijika --dry-run   # preview the commands
npm run register -t nijika             # register one bot
npm run nijika
```

`npm run register` without `-t` registers every bot that has both `config.json` and
`.env`. Global registration **prunes guild-scoped commands**; see
[registering slash commands](docs/contributing/local-setup.md#registering-slash-commands)
for test-guild registration and the opt-out flags. Registration is separate from
deployment: LCM builds and runs the bots from the
[LCM release](docs/contributing/lcm-release.md).

## Commands

A bot exposes only the command IDs listed in its `config.json` `commands`. Related
actions are grouped under one root. `/help` shows a private root-command overview
with a category selector, whose first entry returns to the overview. A category lists
its commands, one section each with a **Details** button that opens that command's paths
and options with a **Back** button; long categories page in place. `/help command:<name>`
opens the detail page directly. Admin-only paths are hidden from non-admins.
`/role panel` posts a public role-claim panel: one section per role (up to 25) with a
toggle button beside it.

| Area              | Commands                                                                                                                 |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Grouped roots     | `/activity`, `/ai`, `/announce`, `/feed`, `/giveaway`, `/reply`, `/role`, `/thread`, `/traffic`, `/archive`, `/settings` |
| Activity reports  | `/traffic overview`, `channel`, `me`, `user`, `apps`, `emoji`, `sticker`                                                 |
| Server and roles  | `/role`, `/level_detail`, `/roll_call`, `/ban_user`                                                                      |
| Bot persona       | `/talk`, `/change_avatar` (Manage Server)                                                                                |
| Utilities and fun | `/help`, `/bug_report`, `/random_restaurant`, `/give_score`, `/gay`                                                      |
| Administration    | `/db stats`, `schema`, `list`, `get` (nijika only)                                                                       |
| Context menus     | Get avatar (from a member or a message author), get sticker, score a message, delete a bot message                       |

Upgrading from standalone commands such as `/feed_subscribe`, or from the removed
`/emoji_frequency`, `/sticker_frequency` and `/db_list_message`? See
[grouped slash commands](docs/upgrading.md#grouped-slash-commands) and
[message statistics commands](docs/upgrading.md#message-statistics-commands).
To add a command, follow [adding a slash command](docs/contributing/adding-a-command.md).

`/feed` follows X accounts, Bahamut boards (new topics) and threads (new floors),
and YouTube channel videos. `/feed subscribe`
requires `platform` and `target`, with an optional destination `channel`, then
opens a private filter editor. Nothing is stored until **Save**. `/feed list`
shows the subscriptions in channels you can see as one private message, eight per page:
each has a **Remove** button, and a menu opens its filter editor in the same message.
`/feed unsubscribe` with no target asks for confirmation in place before clearing a channel.
See [feed configuration and examples](docs/configuration.md#feed-subscriptions).

## Project layout

```text
src/
  core/         contracts, errors, Result, i18n, IoC, logging, policies
  persistence/  repository contracts and Mongoose storage
  infra/        Discord, MongoDB, HTTP and provider adapters
  application/  feature services shared by handlers and plugins
  handlers/     commands, buttons, modals, select menus
  plugins/      features, event subscriptions and scheduled jobs
  bot/          composition roots (one directory per bot) and lifecycle
  i18n/         en and zh-TW translation catalogs
scripts/        runtime launcher, environment setup, release build, codegen
tools/          operator CLIs: host migration, archive benchmarks, earthquake caller
test/           unit, integration, contract and i18n suites
```

Lower layers never import higher ones, and handlers and plugins do not import each
other; ESLint enforces the boundaries.
[Architecture](docs/architecture.md) explains the layers, startup, plugins and
dependency injection, the request flow and message archive ownership.

## Documentation

The [documentation index](docs/README.md) lists the guides under `docs/`.

| Task                                       | Guide                                                   |
| ------------------------------------------ | ------------------------------------------------------- |
| Install and run locally                    | [Local setup](docs/contributing/local-setup.md)         |
| Configure a bot                            | [Configuration](docs/configuration.md)                  |
| Understand the system                      | [Architecture](docs/architecture.md)                    |
| Operate the message archive and `/traffic` | [Message archive](docs/message-archive.md)              |
| Moderate threads                           | [Thread moderation](docs/thread-moderation.md)          |
| Publish and schedule announcements         | [Announcements](docs/announcements.md)                  |
| Build, deploy and operate the LCM release  | [LCM release](docs/contributing/lcm-release.md)         |
| Diagnose database or connectivity problems | [Operations](docs/contributing/operations.md)           |
| Upgrade an existing installation           | [Upgrade notes](docs/upgrading.md)                      |
| Move to another host                       | [Migration runbook](tools/migration/README.md)          |
| Measure archive performance                | [Archive benchmarks](tools/archive-benchmark/README.md) |
| Add a command, plugin or persisted model   | [Contributing](CONTRIBUTING.md)                         |
| Review releases                            | [Changelog](CHANGELOG.md)                               |

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md) owns the [quality gates](CONTRIBUTING.md#quality-gates)
that must pass before every commit and the
[architectural rules](CONTRIBUTING.md#architectural-rules). Security issues are
reported as described in
[reporting a security vulnerability](CONTRIBUTING.md#reporting-a-security-vulnerability).

## License

[MIT](LICENSE).
