# Architecture

How the code is organized and how a request moves through it. Feature behaviour
lives in the human guides and in JSDoc on the owning modules; the
[root AGENTS.md](../AGENTS.md) lists which file to read before editing an area.

## Layers and boundaries

| Layer                              | Responsibility                                             |
| ---------------------------------- | ---------------------------------------------------------- |
| [core](../src/core/)               | Contracts, errors, Result, i18n, IoC, logging and policies |
| [persistence](../src/persistence/) | Repository contracts and Mongoose storage                  |
| [infra](../src/infra/)             | Discord, MongoDB, HTTP and provider adapters               |
| [application](../src/application/) | Feature services that handlers and plugins share           |
| [handlers](../src/handlers/)       | Commands and interaction entry points                      |
| [plugins](../src/plugins/)         | Features, subscriptions and scheduled jobs                 |
| [bot](../src/bot/)                 | Composition roots, service tokens and lifecycle            |

ESLint enforces the boundaries ([`eslint.config.mjs`](../eslint.config.mjs)). Each
layer imports only layers listed before it: core nothing; persistence core (it
declares the per-guild [`GuildConnection`](../src/persistence/connection.ts) that
`infra/mongo` builds); infra core and persistence; application core, persistence
and infra. Handlers and plugins may import application and below, but not each
other; handlers take `BaseBot` as a type only. Plugins reach services through their
context; the only `src/bot` modules they may import are the
[tokens](../src/bot/tokens.ts) and [guild lookup](../src/bot/guild-registry.ts)
contracts. Application services never import `src/bot`: they declare narrow ports,
such as [`GuildLookup`](../src/application/guild-lookup.ts), that composition roots
satisfy. Raw MongoDB access belongs in persistence repositories. `src/` never
imports `scripts/`; `tools/` owns operator workflows.

Code with more than one consumer goes to `application/` (for example the activity,
announcement, giveaway, moderation-vote and temporary-role services, and archive
control); code with one consumer stays with it. Infra holds adapters and probes
only: Discord helpers, the bounded `fetch` HTTP client, connection management, MongoDB
administration, storage measurement, process checks and the store for images servers
upload through `/settings`.

## Processes and composition

Each personality (`nijika`, `tomori`, `konata`, `gopher`, `msg-archive`) is its own
process with a composition root under `src/bot/<bot>/` that extends
[`BaseBot`](../src/bot/index.ts), selects plugins with `this.use(...)`, lists the
automatic features `/help` explains (`helpFeatures`) and binds the services it needs. Shared behaviour is opt-in per bot through `config.json`
(`commands`, feature blocks). Tomori and Nijika extend
[`CommunityBot`](../src/bot/community-bot.ts), one composition with the
[guild settings](../src/bot/guild-settings.ts) factory; Nijika adds `/db`. msg-archive
alone binds the archive writer and control services.

## Startup and shutdown

1. Bootstrap validates the environment ([`env.ts`](../src/core/config/env.ts)) and
   `config.json` against the bot's composed schema
   ([`config-schema.ts`](../src/bot/config-schema.ts)); invalid values exit 1.
2. `BaseBot` receives that validated `Env` (it never reloads the environment), builds
   services and runs every plugin's `init`, then `start`.
3. Listeners attach before guild registration. Database-backed bots wait for MongoDB
   (`MONGO_READY_TIMEOUT_SECONDS`) before logging in.
4. After login, guilds register, per-guild repositories connect and `onReady` runs.
   A guild whose database fails is isolated and retried; on recovery its plugins
   get `onGuildDatabaseReady`. Events arriving before handlers are registered are
   held in order ([`startup-event-queue.ts`](../src/bot/startup-event-queue.ts)).
5. `PLEIADES_READY_FILE`, when set, is written once Discord, repositories and every
   plugin are ready; a disabled plugin withholds it. It attests startup only.
6. Liveness is `GET /healthz` on loopback ([`health.ts`](../src/core/http/health.ts)):
   503 until startup finishes, after two minutes without the gateway or after an
   event-loop stall over 5 s; the relay and alert APIs serve it on their ports,
   `HEALTH_PORT` adds a listener of its own.

Shutdown runs `onShutdown` in reverse registration order within a deadline,
including for disabled plugins; a second signal exits at once. Discord.js handles
reconnection. Uncaught exceptions are tolerated only for a narrow whitelist of
transient network errors.

## IoC and plugin lifecycle

The typed [`ServiceContainer`](../src/core/ioc/) binds singletons by
`ServiceToken<T>` from the [`TOKENS`](../src/bot/tokens.ts) catalog. Factories and
registries hold per-guild state. Handlers use `BaseBot` accessors; plugins resolve
the same instances through their context. A token bound by only some bots (such as
msg-archive's `ArchiveControlFactory`) resolves to `undefined` elsewhere.

| Hook                   | Responsibility                                                       |
| ---------------------- | -------------------------------------------------------------------- |
| `init`                 | Resolve dependencies; the only phase allowing `ctx.registerInstance` |
| `start`                | Attach listeners and start background work                           |
| `onReady`              | Work needing registered guilds and Discord readiness                 |
| `onGuildDatabaseReady` | Rebuild a recovered guild's database-backed jobs                     |
| `onShutdown`           | Release resources, tolerating partial initialization                 |

Plugin factories parse their config with zod, so invalid blocks fail at
composition. A hook failure disables only that plugin; the bot keeps running,
readiness is withheld, and an error log and a notice in each debug channel name it. The recipe is in [`src/plugins/AGENTS.md`](../src/plugins/AGENTS.md).

## Request flow

```text
Discord gateway event
  -> ClientEventBridge
       -> pre-fan-out gates: PunishmentGate, then ThreadModeration (awaited)
       -> plugin subscriptions (concurrent)          for message and member events
       -> InteractionRouter + middleware             for interactions
            -> generated registry -> handler -> application service / repository / adapter
```

- **Gates** run before any plugin or handler sees an event; the first gate that
  refuses an event stops it. A gate in the concurrent plugin fan-out would race
  with automatic replies.
- **Routing.** Slash commands route by name; components and modals by the leading
  custom-ID segment. `npm run handlers:gen` writes the registries, and CI checks
  they are current. Grouped roots (`/feed`, `/thread`, ...) route by the exact
  group/subcommand pair to `CommandAction`s under `<root>/actions/`, which are never registered.
- **Middleware** wraps dispatch: per-guild locale and time-zone context, an
  `INTERACTION_CREATE` audit line for every dispatched interaction except autocomplete
  (kind, [feature id](../src/infra/discord/interaction-feature.ts), member and channel
  IDs), a usage count for each served guild interaction, and a card for each command in
  the guild's debug channel.
- **Failures.** Handlers return or throw `DomainError`; the router answers with a
  private localized reply and a trace ID, logged with the feature id. Failed
  autocomplete returns no choices.

## Persistence model

- **Database per guild.** Each guild has its own MongoDB database; the guild is the
  isolation boundary, and records are additionally scoped by bot ID where several
  bots share a guild.
- **Repositories.** [`buildRepos`](../src/persistence/repositories/index.ts) gives a
  per-guild bundle that tests replace with fakes. Operational failures return
  `Result<T, DatabaseError>`; a missing record is an empty success; invalid
  arguments throw. Archive repositories throw driver errors instead, which the
  worker classifies.
- **Connections.** [`MongoConnectionManager`](../src/infra/mongo/connection-manager.ts)
  keeps one client per bot process (bounded by `MONGO_MAX_POOL_SIZE`) and selects each
  guild's database on it with `useDb`. Opening a guild checks that database, then
  registers its models once and builds indexes. A failed database check disables only
  that guild; a client that cannot connect disables every unopened guild, and both
  recover after `MONGO_RECOVERY_INTERVAL_MS`.
- **No transactions.** Standalone MongoDB is supported, so multi-step changes use
  single-document atomic updates: conditional status switches (`open` → `judging`,
  `scheduled` → `publishing`) that record the claiming process, partial unique
  indexes for "one open item" rules, and revision compare-and-swap for settings.
- **Recovery.** Plugins that schedule work (votes, announcements, activities,
  giveaways, temporary roles) rebuild their timers from storage in `onReady` and
  `onGuildDatabaseReady`. In-memory state (drafts, panels, cooldowns, card redraws)
  is deliberately lost on restart.
- **Expiry.** Ended records carry a `purge_at` (or similar) field with a TTL index;
  nothing runs a cleanup scheduler.
- **Reply withdrawal.** Link previews and LLM chat answers are linked to the message
  they answer (`replylinks`, seven days) and deleted with it, also after a restart;
  deletions come from the raw gateway stream
  ([`ReplyWithdrawal`](../src/application/reply-withdrawal/reply-withdrawal.ts)).
- **Usage.** Nijika, Tomori and Konata count interactions, automatic replies, previews,
  posts and human messages through the bot's
  [`UsageRecorder`](../src/application/usage/recorder.ts) (`TOKENS.UsageRecorder`, a
  no-op elsewhere) under [feature ids](../src/application/usage/features.ts). Counters
  stay in memory and are written once a minute and on shutdown to `usage_daily` (per
  bot, day and feature, kept) and `usage_members_daily` (per member, TTL); a failed
  write drops that minute. Each bot also keeps its personality key and guild list in
  `ops_bot_presence` in the `usage.hubGuildId` database; the digest names bots by key. Days follow `usage.timeZone`, not `timeZone`.
- **Operator digest.** Konata's [`ops-digest`](../src/plugins/ops-digest/plugin.ts) plugin
  reads the registry, every listed guild's usage through the shared client
  (`ConnectionManager.readDatabase`, which creates nothing) and each bot's log files,
  and records each posted period in `ops_digest_runs` in the hub database.

## Guild settings

Tomori and Nijika keep per-server preferences in an application-scoped singleton
document per guild database, versioned so a future schema upgrades on read. Saved
preferences are combined with operator capabilities from `config.json` into an
immutable effective snapshot that commands, components and plugins read. Missing
settings fail closed. Contract and schema-version checklist:
[`src/application/guild-settings/AGENTS.md`](../src/application/guild-settings/AGENTS.md).

## Message archive ownership

Only msg-archive receives the archive writer capability, through separate
reader/writer connection pools; other bots get only read-only repositories
(`ArchiveStatsRepo`, `GayStatsRepo`). The message-backup plugin owns the durable
Gateway inbox, serialized mutations, reconciliation, periodic passes and full
backups. `/archive` handlers enqueue jobs and read status through the application
[control service](../src/application/archive/control.ts) and never write archive
data. Invariants: [`src/plugins/message-backup/AGENTS.md`](../src/plugins/message-backup/AGENTS.md).

## Errors, logs and localization

- `DomainError` carries a code, translation key, parameters and cause; expected
  failures use `Result`; adapters translate external errors.
- `ConfigurationError` marks a deployment fault: fail fast at startup, or log and
  answer with a trace ID when a feature finds it only at use.
- Pino logs carry bot and guild context; file logs are JSON Lines under `LOG_DIR`,
  one file per guild and local day (routed from pino's write metadata, not by
  re-parsing records), closed at midnight and pruned after `LOG_RETENTION_DAYS`.
- Error lines name their source: `logError` with a `component` gives the headline
  `<component>: <what failed>` and a `component` field. A poller logs a repeating
  upstream failure once as a warning when it starts and once when it recovers, with
  the failure count and duration; social feeds repeat a missing account at most daily.
- A restart logs one line each for registered handlers and guilds; per-item detail
  is `debug`.
- User-facing text comes from aligned `en` and `zh-TW`
  [catalogs](../src/i18n/locales/); a test rejects CJK literals in source.
  Guild-scoped output renders in the guild's language; private panels follow the
  user's Discord locale. The translator is bound before startup completes and never
  optional: handlers use `bot.t(key, params)`, plugins `ctx.translator`, and a key
  missing from every catalog shows itself and logs one warning.

## Deployment boundary

The launcher ([`scripts/runtime.mjs`](../scripts/runtime.mjs)) selects the exact
official Node.js in `.nvmrc` and the pinned chart fonts in `.fonts/`. [LCM](https://github.com/ACaccel/LCM), a separate deployment project, builds one read-only
release with `npm run build:release` and runs it through
[`bin/start.cjs`](../bin/start.cjs); configuration, data and logs come from the
environment. Running bots hold no repository credentials. See
[deployment](ops/deploy.md).

Every bot shares one `PLEIADES_DATA_DIR` and `LOG_DIR`, so per-bot state (logs,
the [attachment cache](../src/infra/discord/attachment-cache.ts), server images) is
namespaced by Discord client id; only the deleted-attachment archive is shared.

## Design trade-offs

| Choice                            | Benefit                                        | Cost                                                   |
| --------------------------------- | ---------------------------------------------- | ------------------------------------------------------ |
| One process per personality       | Fault isolation, per-bot config and commands   | Shared code runs once per bot; no cross-bot memory     |
| Manual typed IoC                  | Explicit wiring, compile-time token types      | Composition roots must bind every service by hand      |
| Compiled JavaScript in releases   | Fast startup, small memory, type-checked build | Development runs (`ts-node`) differ from the release   |
| Database per guild                | Natural isolation and per-guild recovery       | Cross-guild queries need the read-only `/db` path      |
| No MongoDB transactions           | Works on standalone MongoDB                    | Atomic single-document patterns everywhere             |
| One process per application       | In-memory snapshots and panels stay simple     | Replicas would need cross-process cache invalidation   |
| Discord send, then database write | Users see results even during database trouble | A crash in between can duplicate a feed post or notice |
| Rank gates on disclosure only     | Logs and caches keep complete data             | Host storage holds private-channel content             |
