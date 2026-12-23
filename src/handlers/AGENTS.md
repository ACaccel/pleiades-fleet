# Handlers

Commands, context menus, buttons, modals and select menus. Build messages with
[`src/infra/discord/AGENTS.md`](../infra/discord/AGENTS.md).

## Adding a command

1. Create `commands/<snake_case_name>/index.ts` extending `Command` from `@cmd`; use
   `setConfig` with a category from [`command.ts`](commands/command.ts).
2. Keep input, authorization, translation (`bot.t`) and replies in the handler; defer
   before slow work. Add `en` and `zh-TW` keys (`commands.json`, `replies.json`,
   `errors.json`); `replyForError` fallbacks need `{{traceId}}`. `commands.json` texts also
   register as en-US/en-GB/zh-TW localizations (max 100 characters); names stay English.
3. Run `npm run handlers:gen`, commit it, and follow [config-field](../../docs/agents/config-field.md).
4. Test happy and failure paths with [Discord fixtures](../../test/fixtures/discord/README.md);
   MongoDB tests use `withFreshConnection` (no fixed database name); port-binding tests
   without MongoDB go in `integration-nodb`.

Bound `integer`/`float` options with `min`/`max` and text with `minLength`/`maxLength`;
read them through [typed helpers](../infra/discord/options.ts). `guildOnly` and
`defaultMemberPermissions` only shape registration: recheck both at execution.

## Grouped commands

A `GroupedCommand` root (`commands/<root>/index.ts`) lists routes `{ group?, name, action }`.
Each action is a `CommandAction` (options, `execute`, optional `autocomplete` and
`validateBotConfig`) in `<root>/actions/<group->name.ts`; the root's helpers live in
`<root>/shared/`. Actions localize under `commands:<root>.subcommands.<action>` or
`commands:<root>.groups.<group>.subcommands.<action>`.

- Each action keeps its own authorization; never gate a mixed-access root as admin-only.
- `adminOnly` hides a route from `/help`; `isAvailable(botConfig)` keeps it out of
  registration (stale registrations still answer), `disabled_command_routes` also refuses
  them; `validateBotConfig` fails startup.
- `commands/` holds top-level commands and `*-shared/` code several commands use
  (`handlers:gen` rejects anything else); code several handler families share lives in
  `src/handlers/<feature>-shared/`. Custom IDs stay independent of command names.

## Size cap and autocomplete

ESLint caps every file under `src/handlers/` at 150 lines (the command framework
`commands/command.ts` excepted). Extract pure logic into sibling kebab-case files with
named exports; move code to `src/application/` only when a plugin also needs it. Autocomplete answers from database or cache only (three-second
deadline), returns `[]` for unusable states and applies the command's visibility checks.

## Mention safety

Every message that re-posts member-authored text sets explicit `allowedMentions`, and
cards never ping.

- A needed ping is a plain-text line before the card (mobile push shows `content`, not
  V2 text), allowing only the intended users or roles; if the card fails, delete the line
  (earthquake warnings keep it).
- Re-posted member content (auto-replies, event mirrors, feed posts, relayed
  notifications, reply lists) pings nobody; no member-triggered message pings
  `@everyone` or `@here`.
- One message pings at most 50 users (Discord's mention and length limits).
- A non-mentionable role pings only when both the bot and the actor hold Mention
  Everyone; otherwise refuse.

## Privacy-aware data commands

Aggregates (`/traffic`, archive-aware `/fun gay`) use
[`resolveVisibleChannelIds`](commands/traffic/shared/visibility-filter.ts) and must:

1. Count only channels passing the invoker's `ViewChannel` and rank ceiling.
2. Cap public replies at `min(userRank, commandChannelRank)`, private ones at
   `userRank`; a public reply also needs every reader of the command channel to see
   the source. Unknown membership fails closed; private threads never count publicly.
3. Judge threads through their parent; count a deleted channel only when its last
   record says `@everyone` could view it.
4. Filter before aggregating, use one permitted set for every statistic, and answer a
   hidden channel like a missing one. Emoji and sticker counts are the exception.

`/db` is exempt only because it is admin-only and private.

## MEE6 dependency

Never bypass the leaderboard cache in [`leaderboard.ts`](commands/level/shared/leaderboard.ts):
MEE6 bans clients that poll too often ([Key Decisions](../../docs/architecture.md#key-decisions)).
