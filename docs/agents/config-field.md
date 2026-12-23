# Add or change a configuration field

Use for any new or changed environment variable, `config.json` field, command ID in
`commands`, or `/settings` preference.

1. **Schema.** Environment variables go only in
   [`src/core/config/env.ts`](../../src/core/config/env.ts) (rule 2). `config.json`
   blocks are validated by the owning zod schema (strict; unknown keys fail startup); a
   new block is registered with its bots in
   [`config-schema.ts`](../../src/bot/config-schema.ts).
   Settings preferences follow
   [`src/application/guild-settings/AGENTS.md`](../../src/application/guild-settings/AGENTS.md).
2. **Validation.** Invalid values fail at startup with a `ConfigurationError`; no
   silent defaults for secrets. Add a test for the accepted range and a rejection.
3. **Examples.** Update every affected `src/bot/<bot>/config.example.json` with a
   working placeholder value; a test validates each example against its bot's schema.
4. **Docs.** Run `npm run config:docs` to regenerate the
   [reference](../reference/config.md), then update the owner documents from
   [`scripts/doc-owners.json`](../../scripts/doc-owners.json): usually a row in
   [`docs/configuration.md`](../configuration.md) and its [zh-TW twin](../zh-TW/configuration.md). Describe
   only what the schema cannot express; link the schema for fields and defaults.
5. **Upgrade notes.** If an existing deployment must act (new required key, renamed or
   removed field, new command to register), apply the footer rule in the
   [root AGENTS.md](../../AGENTS.md#documentation-policy) and list the action under
   "Operator actions" in [CHANGELOG.md](../../CHANGELOG.md).
6. **Deployed instances.** If the live deployment needs the change, follow
   [deploy-config](deploy-config.md).
7. Run `npm run verify`.
