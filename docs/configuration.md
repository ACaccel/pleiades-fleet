English | [繁體中文](zh-TW/configuration.md)

# Configuration

Each bot reads secrets and paths from its environment and deployment settings from
its `config.json`; Tomori and Nijika add per-server preferences edited in
[`/settings`](guides/settings.md). Start from a bot's `config.example.json` and
`.env.example`, copied to `config.json` and `.env` beside them; use JSON **strings**
for Discord IDs, and keep `config.json` and `.env` out of Git.

## Configuration layers

| Layer                        | Holds                                                                                     | Edited by       | Takes effect                       |
| ---------------------------- | ----------------------------------------------------------------------------------------- | --------------- | ---------------------------------- |
| Process environment          | Secrets, ports, paths; on [LCM](operations.md#deployment) the instance's environment file | Operator        | Restart                            |
| `src/bot/<bot>/.env`         | The same keys for local development                                                       | Developer       | Restart                            |
| `config.json`                | Commands, guild channel/role maps, feature blocks, ceilings                               | Operator        | Restart; commands also re-register |
| `/settings` (guild database) | Per-server features, scopes, channels, language, time zone                                | Server managers | Immediately                        |

Precedence, highest first:

| Question                                 | Winner                                                                                               |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| A key set in both environment and `.env` | The process environment; `.env` may be absent                                                        |
| A preference `/settings` exposes         | The server's saved setting; `config.json` only seeds servers once on first startup                   |
| A capability or ceiling                  | `config.json` (providers, proxy lists, preview counts, cooldown floors); `/settings` stays within it |
| Secrets, endpoints, installed commands   | Environment and `config.json` only; `/settings` cannot change them                                   |

[`env.ts`](../src/core/config/env.ts) validates the environment and strict schemas
validate `config.json`: an invalid value or unknown key stops startup. Every
`config.json` field, per bot, is in the generated [reference](reference/config.md).

## Environment variables

| Key                                                                                   | Requirement / default                                                                                                                          |
| ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `TOKEN`, `CLIENT_ID`                                                                  | Required Discord token and application ID                                                                                                      |
| `MONGO_URI`                                                                           | Required except for gopher; server and options only, no database path                                                                          |
| `MONGO_READY_TIMEOUT_SECONDS`                                                         | Wait for MongoDB before login, default `120`; `0` skips; a timeout exits 1                                                                     |
| `MONGO_RECOVERY_INTERVAL_MS`                                                          | Guild database recovery polling, default `60000`                                                                                               |
| `MONGO_MAX_POOL_SIZE`, `MONGO_SERVER_SELECTION_TIMEOUT_MS`, `MONGO_SOCKET_TIMEOUT_MS` | The bot's one shared client: pool size `50`; server wait `30000` ms; socket timeout `0` (none)                                                 |
| `NODE_ENV`, `LOG_LEVEL`                                                               | `development` (default), `test`, `production`; `info` (default) or another pino level                                                          |
| `LOG_DIR`                                                                             | File log root, default `logs`, relative to the working directory or absolute; empty: stdout only; leading or trailing whitespace stops startup |
| `LOG_RETENTION_DAYS`                                                                  | Days of file logs kept, default `90`; `0` keeps all                                                                                            |
| `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `XAI_API_KEY`                | Keys for the LLM providers you use; konata's [`ai.models`](#feature-blocks) decides which are required                                         |
| `CWA_API_KEY`                                                                         | Nijika/Tomori CWA earthquake reports; free key from opendata.cwa.gov.tw                                                                        |
| `EARTHQUAKE_ALERT_PORT`, `EARTHQUAKE_ALERT_KEY`                                       | Nijika/Tomori early-warning API port and bearer key (32+ characters)                                                                           |
| `NOTIFY_API_PORT`, `NOTIFY_API_KEY`, `NOTIFY_API_KEYS`                                | Konata notification relay port and [keys](guides/notification-relay.md#keys) (32+ characters each)                                             |
| `MONGO_INSPECT_URI`                                                                   | Read-only MongoDB account for nijika's `/db`; required once `db` is enabled                                                                    |
| `PLEIADES_CONFIG_FILE`                                                                | Absolute path of `config.json`, default `src/bot/<bot>/config.json` (`dist/` in a release)                                                     |
| `PLEIADES_DATA_DIR`                                                                   | Writable root for attachment caches and server images, default `./data`                                                                        |
| `PLEIADES_BOT`                                                                        | Bot that `bin/start.cjs` starts when no argument names it                                                                                      |
| `PLEIADES_READY_FILE`                                                                 | Startup marker a supervisor may request; not a health check                                                                                    |
| `HEALTH_PORT`                                                                         | Loopback port serving only [`/healthz`](operations.md#health-checks); must differ from the API ports, which serve it too                       |
| `PLEIADES_FONT_DIR`                                                                   | Absolute font directory; the launchers set it, otherwise `.fonts` in the working directory                                                     |
| `PLEIADES_NODE_PREFIX`, `CONDA_EXE`                                                   | Node runtime for the launcher, Conda for `scripts/setup-mongo.sh`; see the [README quick start](../README.md#mongodb)                          |

## Common `config.json` fields

| Field                         | Purpose                                                                                 |
| ----------------------------- | --------------------------------------------------------------------------------------- |
| `admin`                       | Bot-admin user IDs: `/ai whitelist`, anonymous `/talk`, `/db`, `/archive`, notices      |
| `language`                    | `zh-TW` (default) or `en`, also for registered command text                             |
| `timeZone`                    | IANA zone for report calendars and dates, default `UTC`                                 |
| `commands`                    | Command IDs to expose; grouped roots such as `feed` or `thread`, never subcommand paths |
| `disabled_command_routes`     | Routes of listed grouped commands to leave out, such as `fun gay` or `role temp create` |
| `guilds.<id>.channels`        | Symbolic channel names mapped to channel IDs                                            |
| `guilds.<id>.permission_rank` | [Channel privacy](#channel-privacy) ranks and member clearance                          |

A disabled route is missing from Discord and `/help`, and a stale registration of it is
refused privately; an entry that names no route of a listed command stops startup. After
changing either field, [register the commands again](operations.md#registering-slash-commands).

### Symbolic channels

| Name       | Used by                                                     |
| ---------- | ----------------------------------------------------------- |
| `debug`    | Command logs, startup notices, archive panels and notices   |
| `event`    | Event mirroring (edits, deletions, member and role changes) |
| `giveaway` | `/giveaway create destination:configured`                   |

A missing channel mapping skips that output. Tomori and Nijika ignore these channels;
set their destinations, and earthquake delivery, in `/settings`.

## Feature blocks

Each block is validated by the schema linked here, which is the reference for its
fields and defaults; the matching `config.example.json` shows a working value.

| Block                                           | Bots                   | Schema                                                                                                                 |
| ----------------------------------------------- | ---------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `social_link_preview` (+ `gallery`)             | nijika, tomori         | [`social-link-preview/config.ts`](../src/plugins/social-link-preview/config.ts)                                        |
| `social_feed`                                   | nijika, tomori         | [`social-feed/config.ts`](../src/plugins/social-feed/config.ts)                                                        |
| `guild_events`                                  | nijika, tomori         | [`guild-events/config.ts`](../src/plugins/guild-events/config.ts)                                                      |
| `auto_reply`                                    | nijika, tomori         | [`auto-reply/config.ts`](../src/plugins/auto-reply/config.ts)                                                          |
| `guild_settings`                                | nijika, tomori         | [`guild-settings.ts`](../src/bot/guild-settings.ts)                                                                    |
| `thread_moderation`                             | nijika, tomori         | [`thread-moderation.ts`](../src/bot/thread-moderation.ts); requires `MONGO_URI`                                        |
| `bug_report`                                    | nijika, tomori         | [`bug-report/config.ts`](../src/application/bug-report/config.ts)                                                      |
| `temp_role`                                     | nijika, tomori         | [`role/shared/config.ts`](../src/handlers/commands/role/shared/config.ts)                                              |
| `level_roles`                                   | nijika, tomori         | [`level/shared/config.ts`](../src/handlers/commands/level/shared/config.ts)                                            |
| `earthquake_alert`                              | nijika, tomori         | [`alert-config.ts`](../src/plugins/earthquake/internal/alert-config.ts)                                                |
| `usage`                                         | konata, nijika, tomori | [`usage/config.ts`](../src/application/usage/config.ts)                                                                |
| `ai`                                            | konata                 | [`ai/policy.ts`](../src/application/ai/policy.ts)                                                                      |
| `notificationRoutes`                            | konata                 | [`notification-relay/internal/config.ts`](../src/plugins/notification-relay/internal/config.ts)                        |
| `ops_digest`                                    | konata                 | [`ops-digest/config.ts`](../src/application/ops-digest/config.ts); needs `usage.hubGuildId`                            |
| `llm_auto_reply`, `identity_sync`               | gopher                 | [`llm-auto-reply`](../src/plugins/llm-auto-reply/config.ts), [`identity-sync`](../src/plugins/identity-sync/config.ts) |
| `backup_server`, `archive_runtime`              | msg-archive            | [`message-backup/config.ts`](../src/plugins/message-backup/config.ts)                                                  |
| `backup_interval_minutes`, `backup_log_enabled` | msg-archive            | [`msg-archive.ts`](../src/bot/msg-archive/msg-archive.ts)                                                              |
| `archive_policy`                                | msg-archive            | [`archive/policy.ts`](../src/core/archive/policy.ts)                                                                   |

Notes that the schemas cannot express:

- **Level roles depend on MEE6.** `/level detail` and `/level sync` read MEE6's
  undocumented leaderboard, which bans clients that poll too often and may break.
- **Konata's `ai.models`.** Every provider named in `default` or `allowed` needs its
  key (`XAI_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`), or
  konata exits at startup. Without an `ai.models` block no key is required at startup.
- **Gallery readers** (nhentai, wnacg, E-Hentai) act only in age-restricted channels;
  keep `gallery.prefetchPages` modest because E-Hentai bans fast clients.
- **Archive policy** changes apply to new messages only; they never delete stored ones.
- **Usage statistics** keep daily feature counts per guild indefinitely, and per member ID
  the daily messages and bot uses for `memberRetentionDays` (365); never message content.
  `hubGuildId` names the guild whose database lists each bot's guilds for the
  [operator digest](operations.md#daily-digest), which posts only counts, never member IDs.
- **Gopher** needs `llm_auto_reply.endpoint` while `enabled` is true (there is no
  default) and reads it once at startup; restart it after a change. Its answers reply
  to the triggering message without a mention; list `menu_delete_msg` in its
  `commands` so that message's author can delete a bad answer.

## Channel privacy

`guilds.<id>.permission_rank` supplements Discord permissions with static ranks:
`channels` maps a channel to a rank (default `0`, inherited through parents),
`roles` maps a role to a clearance (a member gets their highest), and `features`
caps a feature at `{ maxChannelRank }` (`null` is unbounded). Data commands such as
`/traffic` never report a channel above the reader's clearance.

Ranks govern what the bots post, not what the host stores: logs, attachment caches
and the deleted-attachment archive under `PLEIADES_DATA_DIR` can contain
private-channel content, so restrict filesystem access to the host.

## Local HTTP APIs

| API                      | Bot            | Enable                                         | Contract                                                                  |
| ------------------------ | -------------- | ---------------------------------------------- | ------------------------------------------------------------------------- |
| Earthquake early warning | nijika, tomori | [Operations](operations.md#earthquake-alerts)  | [`alert-request.ts`](../src/plugins/earthquake/internal/alert-request.ts) |
| Notification relay       | konata         | [Operations](operations.md#notification-relay) | [`request.ts`](../src/plugins/notification-relay/internal/request.ts)     |

Both bind `127.0.0.1` only and check a bearer key before reading the request.
Each bot process needs its own unused port and key.
