# Guild settings

Types and upgrades: [`settings.ts`](../../core/guild-settings/settings.ts); service
and panel: here; storage: [`guild-settings.repo.ts`](../../persistence/repositories/guild-settings.repo.ts);
factory: [`src/bot/guild-settings.ts`](../../bot/guild-settings.ts); guide:
[`docs/guides/settings.md`](../../../docs/guides/settings.md).

## Contract every feature must honour

- Every command, component, message event and destination of a governed feature
  reads the effective snapshot: feature switch, channel scope (exclusions win and
  inherit through parents) and destination. Missing settings fail closed.
- Enforce field authority in the service. Hiding a panel control is not
  authorization; every save rechecks membership, roles and grants.
- Disabling a feature blocks new use only; completion and cleanup of existing items
  (draws, expiry, judgement, deletion) must keep working.
- Destinations are resolved and checked for guild ownership and bot permissions at
  use time; a missing destination stops that output, never falls back to
  `config.json` maps.
- Operator capabilities from `config.json` cap saved preferences; the panel never
  overrides secrets, endpoints, commands or ceilings.
- Delayed work keeps the guild's locale and time zone through asynchronous context;
  never mutate shared translator defaults.
- Select handlers declare their component types in the shared select-menu contract;
  modal submissions consume an owner-bound one-use nonce.
- Votes recheck membership, voter roles and timeout authority at judgement; Tomori
  earthquake updates recheck settings before mentioning a role.

## Persistence rules

- One application-scoped document per guild database with a unique
  application/guild index, a revision and the latest 50 audit entries (actor, time,
  field names only; never reply text, tokens or message content).
- Saves are revision compare-and-swap writes keyed by an operation ID. A save merges
  onto a newer revision unless that revision touched the same fields; undo follows
  the same rule.
- A fixed per-application control database records the servers seeded from
  `config.json` at first startup; later joins get safe defaults.
- One process per application: snapshots are cached in memory without cross-process
  invalidation.

## Bumping the schema version

1. Add the field with a default to the types and zod schema, and raise
   `GUILD_SETTINGS_SCHEMA_VERSION`.
2. Extend `upgradeGuildSettings` so every older version upgrades on read, keeping
   revision and history; a concurrent user save must win over a stale upgrade.
3. Additions that should reach existing servers once (providers, switches) are added
   only in the upgrade step, so a later manager removal sticks.
4. Test upgrade from every earlier version and the upgrade-versus-save race.
5. Add a row to the upgrade notes' schema table, including the rollback impact: an
   earlier release refuses newer records.
6. Retiring a preference without a version bump: ignore it on read and drop it at the
   next save (as for `random_restaurant`).

## Version history

2 defaulted sections · 3 nhentai/wnacg providers once · 4 earthquake section, retired
targeted-reply flag · 5 vote threshold mode · 6 `thread_vote` · 7 thread vote ban
length · 8 `announcements` and publisher roles · 9 claim reviewers · 10 `ehentai` once.
