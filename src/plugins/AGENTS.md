# Plugins

Bot-scoped listeners, subscriptions and scheduled jobs. Interactions belong in
`src/handlers/`; code shared with handlers belongs in `src/application/`.

## Adding a plugin

1. Create `src/plugins/<name>/plugin.ts` with a private zod schema, its inferred
   config type and a factory returning [`Plugin`](../core/plugin/types.ts). Parse the
   config in the factory so invalid values fail at composition.
2. Give it a unique `id`; implement the hooks and subscriptions it
   needs. Export the factory and config type from the plugin and from
   [`src/plugins/index.ts`](index.ts).
3. Register it with `this.use(createXxxPlugin(config))` in each composition root that
   wants it, add user-facing text to both locale catalogs, and follow
   [config-field](../../docs/agents/config-field.md) for its config block. Behaviour
   members trigger by chatting gets a `/help` entry: the root's `helpFeatures` and
   [`help-features.ts`](../handlers/commands/help/help-features.ts).
4. Test pure logic, lifecycle wiring, failures and cleanup under `test/unit/plugins/`.

## Lifecycle

Hook order, phases and failure handling: [architecture](../../docs/architecture.md#ioc-and-plugin-lifecycle).

- Resolve dependencies in `init`; `onShutdown` must cope with partial initialization.
- Anything scheduled from stored records (timers, polls, jobs) is rebuilt in both
  `onReady` and `onGuildDatabaseReady`, and dropped in `onShutdown`; a plugin that only
  does that is a [`createJobRebootPlugin`](job-reboot.ts).
- Scheduled callbacks re-resolve guild settings, locale and time zone when they run.

## IoC contract

- Resolve services with `ctx.resolve(TOKENS.X)` and add new tokens to
  [`TOKENS`](../bot/tokens.ts); publish instances with `ctx.registerInstance` only in `init`.
- Never cast the context to reach the container; allowed imports are in
  [architecture](../../docs/architecture.md#layers-and-boundaries).

## HTTP listeners

A plugin that listens on a port binds `127.0.0.1` only, fails `start` when the port
is taken, closes with `closeServerBounded`, and wraps its app with
`withHealthRoute(config.health, app)` so the port also answers `/healthz`.

## Channel gating

Gate channel behaviour with `PermissionRankPolicy` and add feature keys to
`RankedFeature`; do not add per-plugin `blockedChannels` lists. On Tomori and
Nijika, also check the feature switch and scope from the guild settings snapshot
(see [`src/application/guild-settings/AGENTS.md`](../application/guild-settings/AGENTS.md)).

## Replies to member messages

Hand every message posted in answer to a member's message to the `ReplyRecorder` of
[`createReplyWithdrawalPlugin`](reply-withdrawal/plugin.ts), registered before its
users, so it is deleted with that message. Never use `messageDelete` for this.
