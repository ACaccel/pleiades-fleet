# Persistence

Mongoose schemas and the repositories that are the only code allowed to touch
MongoDB collections. The model is described in
[architecture](../../docs/architecture.md#persistence-model).

## Adding or removing a model

`GuildModels` ([`GuildConnection`](connection.ts)) derives from `SchemaName`. Change
these together:

1. The [schema registry](schemas/index.ts).
2. [`buildRepos` / `Repos`](repositories/index.ts), or the archive factories in
   [`archive-repos.ts`](repositories/archive-repos.ts) for archive collections.
3. Role-aware initialization in `src/infra/mongo/`; model registration derives from
   the registry.
4. The `/db` [inspection catalog](inspect/catalog.ts): summary fields, and a
   `replies:db_inspect.collections.<name>` description in every locale. Collections
   read without a schema go in its schemaless list; a test checks both.

Removing a model leaves its data in place. Collection cleanup is an operator action:
a dry-run-first one-off script under `tools/`, never a startup migration.

## Repository contract

- Every collection, with or without a schema, is read and written through a
  repository in [`repositories/`](repositories/), following the result contract in
  [architecture](../../docs/architecture.md#persistence-model).
- Wrap each operation in `dbResult(operation, fn)` ([`error-translator.ts`](error-translator.ts));
  `try`/`catch` only where a failure needs its own handling (duplicate-key race, `TypeError`).
- Integration-test every repository method against `mongodb-memory-server`
  (`withFreshConnection`: one database per file, emptied after each test;
  `withIsolatedConnection` to list collections, change indexes or close the
  connection), including concurrent-update races for conditional writes.
- [`Repos`](repositories/index.ts) is the per-guild set; repositories outside it
  (hub-guild, driver `Db` and archive ones) are built where they are used.

## Indexes and concurrency

- Indexes are declared on the schema and built when a guild connection opens;
  existing databases gain new indexes on the next start, so keep them cheap to build.
- Never use transactions: one conditional update per state change, recording the
  claiming process where recovery must tell interrupted work apart.
- Keep TTL fields (`purge_at`, or `updated_at` for notification threads) in sync with
  status changes.
- `buildRepos` caches "not blocked" answers ([`thread-moderation-cache.ts`](repositories/thread-moderation-cache.ts));
  a new method that changes bans or managers must invalidate the thread there.
- Store IDs and timestamps, not message content, unless the feature is the archive.
  Never store prompts, responses, interaction tokens or signed URLs.

## Migrations

- Prefer read-time compatibility: older documents read with defaults (for example
  rows without newer fields), and the next write upgrades them.
- Guild settings use versioned schemas upgraded on read with compare-and-swap; follow
  [`src/application/guild-settings/AGENTS.md`](../application/guild-settings/AGENTS.md).
- Data rewrites that cannot be done on read ship as an operator tool with a dry run,
  named under the footer rule in the [root AGENTS.md](../../AGENTS.md#documentation-policy);
  see [retire-legacy](../../docs/agents/retire-legacy.md).

## Archive boundary

Only msg-archive initializes archive collections and indexes, after acquiring
ownership; `buildRepos` holds no archive writer
([ownership](../../docs/architecture.md#message-archive-ownership)).
