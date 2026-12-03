English | [繁體中文](README.zh-TW.md)

# One-off settings migrations

Small tools that move data into a server's `/settings` once, for a release that stops
reading the old location. Each prints its plan and changes nothing unless given
`--apply`, and a second run changes nothing. They write like a panel save: a revision
check and an audit entry under the bot's ID. The running bot does not see the change
until it restarts.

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
