English | [繁體中文](../../../docs/zh-TW/tools/migration/one-off/README.md)

# One-off migrations

Small tools that move data once. Each prints its plan as a dry run; the same command with
`--apply` writes it, and a second run changes nothing. The settings tools write into a guild's
`/settings` like a panel save: a revision check and an audit entry under the bot's ID. The
running bot does not see a settings change until it restarts.

## Running a tool

Run from a checkout with development dependencies, as a user that can read the bot's
environment and configuration. Without a `.env` beside the bot, load the deployed files of
the bot being migrated:

```bash
set -a; . /etc/pleiades/env; . /etc/pleiades/nijika.env; set +a
export PLEIADES_CONFIG_FILE=/etc/pleiades/nijika/config.json
```

## Nijika earthquake routing

`nijika-earthquake.ts` copies each guild's `guilds.<id>.channels.earthquake` and
`guilds.<id>.roles.earthquake` from Nijika's `config.json` into that guild's earthquake
settings, and turns on the feeds the instance runs (`EARTHQUAKE_ALERT_PORT`, `CWA_API_KEY`).
A guild whose settings already name a channel keeps it.

```bash
node scripts/runtime.mjs exec ts-node tools/migration/one-off/nijika-earthquake.ts [--config <file>]
```

It needs a `config.json` that still has those keys. The tool reads the file without
checking the bot schema, but the bot rejects `guilds.<id>.roles`: a file with `roles` is a
saved copy of an older `config.json`, passed with `--config`; a current file yields only the
channel. A guild without stored settings is reported; start Nijika once and run the tool
again. Afterwards remove `roles` and `channels.earthquake` from every `guilds.<id>` entry.

## Persona import

`import-personas.ts` imports the personas of an `identity.json`
(`[{ "name", "color_role", "avatar_file" }]`) and their images into one guild's `/settings`
personas. Copy both into the data directory first (images default to `<data>/avatars/`).
Colour role names are looked up with the bot's token through Discord's REST API: a name no
role has imports the persona without a colour, and a name several roles share stops the
tool. A guild that already has a persona's name keeps its own. Run it as the bot's service
user (so the images it stores are the bot's) from the deployed revision, after the bot has
upgraded the stored settings to its schema version, then restart the bot:

```bash
node scripts/runtime.mjs exec ts-node tools/migration/one-off/import-personas.ts \
  --bot nijika --guild <guild ID> --identity <data>/identity.json [--avatars <dir>]
```

## Usage backfill

`usage-backfill.ts` imports daily interaction counts from a bot's file logs
(`<LOG_DIR>/<client ID>/<guild ID>/*.log`) into each guild's `usage_daily`, marked
`source: backfill`, so usage history also covers the days before live recording. Older log
lines name only `/<command>` (no subcommand); context menus become `ctx:<name>`. Days follow
`--time-zone` (default `Asia/Taipei`). No member data is read or written. Run it as a user
that can read the log tree, against a deployment that already records usage:

```bash
node scripts/runtime.mjs exec ts-node tools/migration/one-off/usage-backfill.ts \
  --bot nijika [--log-dir <dir>] [--from 2026-10-08] [--to <day>]
```

The dry run opens no database; it prints each guild's days, total and top features, then the
totals and skipped lines. With `--apply` a count only raises the stored one, and days the
bot already recorded live are skipped and listed. `LOG_DIR` comes from the loaded
environment unless `--log-dir` is given.

## Reply types

[`reply-type.ts`](../reply-type.ts) converts auto-replies stored with the `[*]` keyword into
random replies in every guild database, reading the MongoDB URI from a bot `.env` file:

```bash
node scripts/runtime.mjs exec ts-node tools/migration/reply-type.ts --mongo-env <bot .env> [--apply]
```
