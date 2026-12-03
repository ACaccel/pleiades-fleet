English | [繁體中文](upgrading.zh-TW.md)

# Upgrade notes

Changes since v1.2.0 that need an operator action or affect rollback. Notes for
v1.2.0 and earlier are in the Git history of this file.

## Configuration and commands

- **`/announce`** needs `announce` in Tomori's and Nijika's `commands`; **`/thread voteban`** needs `thread_moderation` and `thread`.
- **Feeds.** Enable each platform in `social_feed.platforms` (`bahamut`, `youtube`);
  omitted blocks stay off. `/feed` options are now `platform`, `target` and `channel`;
  filters moved to a private editor. Stored subscriptions and cursors need no migration.
- **Feed keywords** are boolean expressions. A stored keyword containing a whole-word
  `and`/`or`/`not`, `&`, `|`, a leading `!` or balanced parentheses now parses as an
  expression; save it in quotes to keep a literal match.
- **E-Hentai readers.** A `social_link_preview.providers` list must include `ehentai`.
- **`config.json` is validated whole.** Startup (and `bin/start.cjs --check`) rejects an
  unknown key, a block on a bot that does not accept it (see the
  [reference](reference/config.md)), an unsupported `language`, an unknown `timeZone` and
  a malformed `level_roles`, which used to be ignored or only logged. Check each instance
  with `--check` before deploying.
- **`npm run register` options go after `--`** (`npm run register -- -t nijika`); the
  command refuses options npm consumed. It validates configs like the bots do and
  honours `PLEIADES_CONFIG_FILE` with `-t`.
- **MongoDB client.** Each bot opens one client and selects each guild's database on it,
  instead of one connection per guild; `MONGO_MAX_POOL_SIZE` (default 50) caps its pool.
  `MONGO_URI` must not name a database: a URI with a path other than `/` stops startup.
- **Flood limits** (optional, with defaults): Gopher `llm_auto_reply` gains
  `forcedCooldownSeconds` (10) and `maxConcurrent` (2); Nijika and Tomori `auto_reply`
  gain `maxRepliesPerMember` (50) and `maxRepliesPerGuild` (1000) for `/reply add`.
  Entries already over a cap stay; only new additions are refused.
- **Reply types (breaking).** `/reply add` takes a `type` (keyword or random) instead
  of the `[*]` keyword, and `/reply list` opens a private panel that filters, pages and
  deletes, replacing `/reply delete`. Re-register Tomori and Nijika, then run
  [`reply-type.ts`](../tools/migration/README.md#one-off-reply-types) once with each bot's
  `.env` (dry run, then `--apply`); until then random interjections stay silent. A
  rollback leaves converted entries silent and keyword entries working.
- **Member and role pickers (breaking).** `/role panel roles`, `/activity rollcall
users` and `/thread ban|allow users` are gone: each takes one `role`/`user` and,
  without one, opens a form with role or member selects. Re-register Tomori and Nijika.
- **Nijika earthquake delivery moved to `/settings`**, as on Tomori. Before deploying, run
  the [one-off tool](../tools/migration/one-off/README.md#nijika-earthquake-routing) (dry run,
  then `--apply`), then delete `channels.earthquake` from Nijika's `config.json` and
  `guilds.<id>.roles` from every bot's (now rejected). Keep copies for a rollback.
- **Commands regrouped (breaking).** Update each `config.json` `commands` per the table
  (unknown names stop startup), then re-register every bot (`npm run register`); Discord
  drops the old names and shows descriptions in each member's client language (English or
  Traditional Chinese). Stored settings keep their keys. `/giveaway delete` and
  `/role temp delete` became `cancel`, now an autocomplete of active temp roles;
  `/level sync` needs valid `level_roles`, and `/thread manager list` lost `page`.

| Before                        | After                          | `commands` entry |
| ----------------------------- | ------------------------------ | ---------------- |
| `/gay`, `/give_score`         | `/fun gay`, `/fun score`       | `fun`            |
| `/level_detail`, `/role sync` | `/level detail`, `/level sync` | `level`          |
| `/ban_user`                   | `/vote timeout`                | `vote`           |
| `/roll_call`                  | `/activity rollcall`           | `activity`       |
| `/random_restaurant`          | removed; delete its block      | none             |

## Server settings schema

Tomori and Nijika read version 11 and upgrade version 10 on first read; older records
are refused (every production record was at version 10 when earlier steps were removed;
versions 5–9 are described in this file's Git history).

| Version | Adds                                                            |
| ------- | --------------------------------------------------------------- |
| 10      | The `ehentai` preview provider, once; managers may remove it    |
| 11      | Empty personas, profile rotation off, `change_avatar` switch on |

**Rollback:** an earlier release refuses newer settings records, so server settings
stop loading until this release returns or the database is restored from a backup
taken before the upgrade. Disable profile rotation first, or the server keeps the
last rotated name and icon.

## Behaviour changes

- **`/vote timeout`** (was `/ban_user`) uses Yes/No buttons and, when a timeout cannot reach the target,
  bans their messages instead; message bans need Manage Messages. Votes and
  punishments are stored and survive restarts. Let open votes finish before a
  rollback: an earlier release cannot judge button votes.
- **Legacy compatibility removed.** `vote` needs server settings (Tomori, Nijika);
  listing it elsewhere stops startup, and `guilds.<id>.roles.ban_user` is ignored. A
  stored thread vote without its ban length is refused instead of banning 24 hours.
  Editing an announcement published before the ping line drops its role mention.
  Replies to bug-report DMs from before the card format no longer route by `#<number>`.
  `config.json` no longer seeds `/settings`, so the `guildsettingsmigrations`
  collection in each bot's control database (named after its client ID) may be dropped.
- **Private refusals.** `/vote timeout`, `/reply add`, `/role panel`, `/level detail` and
  the sticker menu answer refusals only to the requester; the public output is the result itself.
- **Temporary-role claim messages** are cards with the creator, expiry and a live holder
  count; earlier claim messages keep working and convert on their next claim or expiry.
- **Thread vote bans** now expire; bans from earlier vote passes stay until `/thread allow`.
- **Thread claims** go to each server's managers or listed reviewers instead of the
  bot admins, including requests sent to bot admins by earlier releases.
- **Giveaways** use an entry button; 🎉 reactions no longer count as entries. A draw
  whose entrants Discord cannot confirm waits five minutes and tries again.
- **`/change_avatar`** changes the bot's avatar and nickname in the invoking server only,
  from personas each server's managers upload in `/settings`. Every member may use it, under
  the entertainment switch and a per-server cooldown (default 10 minutes). `identity.json` is
  gone: after deploying, re-register the bot (`npm run register -- -t <bot>`), import the old
  personas with the [one-off tool](../tools/migration/one-off/README.md#persona-import) and
  restart the bot.
- **Server profile rotation** (Tomori, Nijika) is a new `/settings` section, off by default.
  It needs the bot's Manage Server and keeps its state and the original icon under
  `<data>/guild-profiles/`. Let only one bot rotate a server.
- **Gopher** answers as a reply to the triggering message, without a ping. Add `menu_delete_msg`
  to its `commands` and run `npm run register -- -t gopher` so that author can delete the answer.
- **Owner-only files.** Data and log files are created `0700`/`0600`; once after deploying,
  `chmod -R go-rwx` the existing `PLEIADES_DATA_DIR` and `LOG_DIR` as the service user.
- **Archive ownership.** msg-archive now recognizes its previous owner as stopped after
  a host reboot or when the old process ID was reused, instead of refusing to start.
- **Link previews** check resolved addresses on every fetch hop; private addresses fail.
- **AI temperature.** Claude models ignore it (the SDK's API version rejects it); OpenAI
  applies it only to gpt-4, gpt-3.5 and chatgpt-4o. Provider attempts time out after 60 s, one retry.
- **Outbound HTTP** uses Node's built-in `fetch` instead of axios: each request has one
  deadline that also covers the response body, `HTTP_PROXY`/`HTTPS_PROXY` are no longer
  honoured, and requests without their own User-Agent send `node`.
- **Health endpoint.** Bots answer `GET /healthz` on their API port, and msg-archive
  on `HEALTH_PORT` once it is granted one; point LCM's checks at it (see the
  [runbook](ops/runbook.md#crash-loops-and-alerts)). A plugin disabled at startup now
  posts a notice in each debug channel.
- **Dependencies.** Dependabot replaces Renovate; `.env` files use Node's parser (process variables win).

## Runtime

`.nvmrc` pins the official Node.js 24.22.1 with npm 10.9.2 under `.runtime/`. Run
`bash scripts/setup-env.sh` once. Deployments use the [LCM release](ops/deploy.md).

- **Compiled releases.** `npm run build:release` type-checks and compiles `src/` into
  `.release/dist/`, and the launcher runs that JavaScript (about 1 s and 200 MB to
  load instead of 6 s and 660 MB). `ts-node`, `typescript` and `tsconfig-paths` are
  development dependencies only. `npm run build:check` replaces `typecheck:emit` and
  no longer writes `dist/`; delete a stale `dist/` from checkouts.
- **Fonts without Conda.** Setup downloads the chart fonts into `.fonts/` and no
  longer needs Conda (`CONDA_EXE` and `PLEIADES_CONDA_PREFIX` are ignored). Rerun
  setup, then delete `.conda-fonts/`. Setup also removes `.runtime/` versions it
  installed for earlier pins. The LCM `fonts` input is unchanged.
