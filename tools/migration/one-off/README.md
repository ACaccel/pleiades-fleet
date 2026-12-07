English | [繁體中文](../../../docs/zh-TW/tools/migration/one-off/README.md)

# One-off migrations

Small tools that move data once. Each prints its plan and changes nothing unless given
`--apply`, and a second run changes nothing. The settings tools move data into a
server's `/settings` for a release that stops reading the old location, and write like a
panel save: a revision check and an audit entry under the bot's ID. The running bot does
not see a settings change until it restarts.

## Running a tool

Run from a checkout with development dependencies, as a user that can read the bot's
environment and configuration. Without a `.env` beside the bot, load the deployed
environment first:

```bash
set -a; . /etc/pleiades/env; . /etc/pleiades/nijika.env; set +a
export PLEIADES_CONFIG_FILE=/etc/pleiades/nijika.json
```

Replace the paths with the instance's own files. Then run the dry run, read its
report, and run the same command again with `--apply` appended.

## Nijika earthquake routing

`nijika-earthquake.ts` copies each guild's `guilds.<id>.channels.earthquake` and
`guilds.<id>.roles.earthquake` from Nijika's `config.json` into that guild's earthquake
settings, and turns on the feeds the instance runs (`EARTHQUAKE_ALERT_PORT`,
`CWA_API_KEY`). A guild whose settings already name a channel keeps it. Run it before
deploying the release that drops those keys:

```bash
node scripts/runtime.mjs exec ts-node tools/migration/one-off/nijika-earthquake.ts
```

`--config <file>` reads another `config.json`. A guild without stored settings is
reported; start Nijika once and run the tool again. Afterwards remove `roles` and
`channels.earthquake` from every `guilds.<id>` entry, because the new release rejects
`roles`.

## Persona import

`import-personas.ts` imports the personas of the retired `identity.json`
(`[{ "name", "color_role", "avatar_file" }]`) and their images into one server's
`/settings` personas. Copy `identity.json` and the images into the data directory first
(`<data>/avatars/` is the default image folder). Colour role names are looked up with the
bot's token through Discord's REST API: a name no role has imports the persona without a
colour, and a name several roles share stops the tool. A server that already has a
persona's name keeps its own. Run it after deploying, as the bot's service user so the
images it stores are the bot's, then restart the bot:

```bash
node scripts/runtime.mjs exec ts-node tools/migration/one-off/import-personas.ts \
  --bot nijika --guild <guild ID> --identity <data>/identity.json [--avatars <dir>]
```

## Usage backfill

`usage-backfill.ts` imports daily interaction counts from a bot's file logs
(`<LOG_DIR>/<client ID>/<guild ID>/*.log`) into each guild's `usage_daily`, marked
`source: backfill`, so usage history starts before recording did. Older log lines name
only `/<command>` (no subcommand); context menus become `ctx:<name>`. Days follow
`--time-zone` (default `Asia/Taipei`). No member data is read or written. Run it after
deploying usage recording, as a user that can read the log tree:

```bash
node scripts/runtime.mjs exec ts-node tools/migration/one-off/usage-backfill.ts \
  --bot nijika [--log-dir <dir>] [--from 2026-10-08] [--to <day>]
```

The dry run opens no database and prints, per guild, the days, interaction total and top
features, then the totals and skipped lines. With `--apply` a count only raises the
stored one, and days the bot already recorded live are skipped and listed. `LOG_DIR`
comes from the loaded environment unless `--log-dir` is given.
