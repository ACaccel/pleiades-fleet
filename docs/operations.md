English | [繁體中文](zh-TW/operations.md)

# Operations

Deploying, configuring, monitoring and recovering the bots. The settings themselves
are in [configuration](configuration.md); moving to another host is in the
[migration runbook](../tools/migration/README.md).

## Deployment

[LCM](https://github.com/ACaccel/LCM) is a separate, self-hosted deployment project.
After a push to `main` passes CI, it builds one read-only release and runs it as the
systemd service `pleiades`, one instance per bot (`pleiades@<bot>`). The repository
holds no other deployment tooling; any supervisor can run a release through its
[launcher](#launcher).

### Build

```bash
npm run build:release   # Node 24 and npm on PATH, network access; no Conda, no tests
```

The build writes `.release/`:

| Path            | Content                                                                      |
| --------------- | ---------------------------------------------------------------------------- |
| `bin/start.cjs` | The [launcher](#launcher)                                                    |
| `dist/`         | JavaScript and source maps compiled from `src/`, and the locales             |
| `package*.json` | Dependency lock, with production-only `node_modules/`                        |
| `fonts/`        | `NotoSansCJKtc-VF.ttf`, `NotoColorEmoji.ttf` and their license `OFL-1.1.txt` |

The build fails on any type error. Fonts come from `$LCM_INPUTS_DIR/fonts` when set,
otherwise from the local font directory. It ends by loading every bot with
`start.cjs --check` from another directory, which proves the tree is self-contained.
CI's `release` job runs the same build.

### Launcher

`node bin/start.cjs [--check] [<bot>]` starts the compiled bot named by the argument
or `PLEIADES_BOT`; a name without compiled code exits with code 2. It defaults
`NODE_ENV` to `production` and `PLEIADES_FONT_DIR` to `<release>/fonts`. `--check`
loads code, fonts and config, prints `ok <bot>` and exits without connecting to
Discord.

### LCM document

```yaml
spec:
  type: service
  adapter: managed
  config:
    source:
      {
        url: https://github.com/ACaccel/pleiades-fleet.git,
        branch: main,
        build: npm run build:release,
        timeout: 20m,
      }
    artifact: .release/
    runtime: node24
    start: bin/start.cjs
    startArgs: [konata] # one per instance; PLEIADES_BOT is equivalent
```

The host grants the build a `fonts` input holding both font files
(`lcm host allow ... --input fonts=<dir>`).

### Smoke test

Before a deployment, check a bot with a real `.env` and network access:

```bash
npm run smoke                     # nijika by default
npm run smoke -- --bot konata
SMOKE_TIMEOUT_MS=60000 npm run smoke -- --bot tomori
```

It validates the environment, pings MongoDB with the configured credentials and logs
in to Discord. Each step times out after 30 seconds; a failure names the step and
exits 1. It does not exercise commands, plugins or HTTP routes.

### Updates and rollback

LCM rebuilds from `main` and keeps earlier releases. A rollback restores code and
dependencies, not configuration, database writes or Discord messages; check the
[changelog](../CHANGELOG.md) and the rolled-back commits' `BREAKING CHANGE:` footers
first. A full msg-archive backup interrupted by a deployment resumes on its own.

## Configuration

### Instance settings

All instances share the release; each has its own environment file and `config.json`.

| Setting                                                   | Instance value                                                        |
| --------------------------------------------------------- | --------------------------------------------------------------------- |
| `TOKEN`, `CLIENT_ID`, `MONGO_URI`, API keys               | Environment file; no `.env` is needed                                 |
| `PLEIADES_BOT`                                            | The bot, unless passed as the first argument                          |
| `PLEIADES_CONFIG_FILE`                                    | Absolute path of that bot's `config.json`                             |
| `PLEIADES_DATA_DIR`, `LOG_DIR`                            | Absolute paths in the writable state directory; both must be set      |
| `NOTIFY_API_PORT`, `EARTHQUAKE_ALERT_PORT`, `HEALTH_PORT` | The port the host grants the instance; the bots ignore `PORT`, `HOST` |

| Bot           | Per-bot keys                                                                             | Port setting            |
| ------------- | ---------------------------------------------------------------------------------------- | ----------------------- |
| `nijika`      | `TOKEN`, `CLIENT_ID`, `EARTHQUAKE_ALERT_KEY`, `CWA_API_KEY`                              | `EARTHQUAKE_ALERT_PORT` |
| `tomori`      | `TOKEN`, `CLIENT_ID`, `EARTHQUAKE_ALERT_KEY`, `CWA_API_KEY`                              | `EARTHQUAKE_ALERT_PORT` |
| `konata`      | `TOKEN`, `CLIENT_ID`, `NOTIFY_API_KEY`, [provider keys](configuration.md#feature-blocks) | `NOTIFY_API_PORT`       |
| `msg-archive` | `TOKEN`, `CLIENT_ID`                                                                     | `HEALTH_PORT`           |

Ports bind to 127.0.0.1 and each also answers [`/healthz`](#health-checks). `nijika`
also takes `MONGO_INSPECT_URI` once [`/db`](#read-only-db) is enabled. msg-archive's
storage budget counts state directories outside the release only when listed in
`archive_runtime.storage.additional_roots`.

`MONGO_URI` and the optional logging and wait settings can live in one shared
environment file. A bot that times out waiting for MongoDB exits 1, so the service's
restart covers a database that stays down. After a configuration change, run
`systemctl restart pleiades@<bot>`.

### Logs

With `LOG_DIR` set, logs go only to `<LOG_DIR>/<bot>/[<guild>/]<date>.log` (JSON
Lines) and the journal keeps startup and fatal errors; an empty `LOG_DIR` logs to the
journal.

### Registering slash commands

Registration is separate from running and deployment. A command reaches Discord only
after it is in the instance's `config.json`, the instance restarts, and registration
runs from a checkout with the same `commands` and `CLIENT_ID`.

```bash
npm run register                                     # every bot with config.json and .env
npm run register nijika -- --dry-run                 # preview names and descriptions
npm run register nijika -- --dev-guild <guild_id>    # one test guild, applies at once
npm run register nijika                              # global
```

- The bot name needs no `--`; options go after `--`, or npm consumes them and the
  command refuses to run. It loads and validates each bot's config as the bot does;
  with `PLEIADES_CONFIG_FILE` set, name the bot.
- **Global registration removes guild-scoped commands in every guild.** Add
  `--keep-guild-commands` to keep them, or `--cleanup-guild-commands` to only remove them.
- Global changes can take up to an hour to appear.
- Without a bot name, a failing bot does not stop the others, but the command exits
  non-zero and names the failures. `--dev-guild` needs a bot name.

## Monitoring

### Health checks

`GET http://127.0.0.1:<port>/healthz` answers 503 until startup finishes, then 200
while the gateway is connected (reconnects under two minutes pass) and the event loop
has not stalled for more than 5 seconds. The relay and alert APIs serve it on their
ports, msg-archive on `HEALTH_PORT`; proxied requests never reach it.

### Crash loops and alerts

- systemd restarts a bot 5 s after it exits non-zero, with no start limit, so a crash
  loop never reaches `failed`. Watch the journal and the restart count:
  `systemctl show -p NRestarts pleiades@<bot>`.
- A hung bot keeps running: only `/healthz` notices. Point LCM's checks at it (an
  `http` check instead of `tcp`; msg-archive needs a granted port in `HEALTH_PORT`)
  with `threshold: 2`, and add an LCM policy that notifies on `health.changed`
  (statuses `down`, `degraded`) for `pleiades`.
- A disabled plugin leaves the bot healthy but posts a notice in each debug channel;
  fix the cause from the error log and restart.
- Discord errors do not drop scheduled work. A giveaway draw Discord cannot serve is
  retried every 5 minutes, and only a deleted channel or giveaway message removes the
  giveaway; moderation votes wait as [server settings](guides/settings.md#moderation-votes)
  describes.

### Daily digest

Konata posts the operator digest (`ops_digest` in its
[configuration](configuration.md#feature-blocks)) at `time`: a daily card of what
needs action plus one line per bot, and a weekly card with availability and usage on
`weeklyOn`. Each period posts once, even across restarts. It needs `usage.hubGuildId`
on every covered bot, `LOG_DIR` for the health block, and view, post and attach
rights in the channel.

Bots with link previews log each embed proxy's results hourly. The daily card names a
proxy asked at least 5 times that gave nothing usable or left half its probes
unanswered, and marks the bot failed when a platform has no working proxy; the weekly
card tabulates every proxy. Replace a named proxy in `social_link_preview`.

To check it on demand, load konata's environment and `config.json` as for the
[one-off tools](../tools/migration/one-off/README.md#running-a-tool), as a user that
can read the log tree: `npm run ops-digest -- [--weekly] [--today <YYYY-MM-DD>]`
prints the card for the day (or week) before `--today`, and `--post` also sends it. A
manual run records nothing, so the scheduled post still happens.

## Optional services

### Notification relay

1. Generate a key with `openssl rand -hex 32`.
2. Set `NOTIFY_API_PORT=<free port>` and the
   [keys](guides/notification-relay.md#keys) in konata's environment; give each
   caller its key through that service's own secret store.
3. Add the route to `notificationRoutes` in konata's `config.json` and let konata
   view, post and embed links in that channel.
4. Restart konata and look for `notification relay API is listening on 127.0.0.1:<port>`.

To rotate the key, change both sides and restart; to disable, remove the port and
restart. What a caller sends is in [notification relay](guides/notification-relay.md).

### Earthquake alerts

For Nijika (Tomori is the same with its own port, key and path):

1. Generate a key with `openssl rand -hex 32`.
2. Set `EARTHQUAKE_ALERT_PORT=4000` and `EARTHQUAKE_ALERT_KEY=<key>` in the bot's
   environment. Optionally set `"earthquake_alert": { "ping_min_local_intensity": "5-" }`
   in `config.json`; the default threshold is 4.
3. Publish the port to the tailnet only, then check it with `tailscale serve status`:

   ```bash
   sudo tailscale serve --bg --set-path /earthquake/ http://127.0.0.1:4000
   ```

4. Restart the bot and look for `earthquake alert API is listening on 127.0.0.1:4000`.
5. Install the [Windows caller](../tools/earthquake-alert/windows/README.md) with the
   URL `https://<server>.<tailnet>.ts.net/earthquake/alerts` and the key, then press
   the app's test button: a `result=test` log line confirms the path without posting.
6. Set `CWA_API_KEY` for Central Weather Administration (CWA) earthquake reports.
   Managers then enable each feed and pick a channel in
   [`/settings`](guides/settings.md#earthquake-notifications).

To disable, remove the port, restart and run
`sudo tailscale serve --set-path /earthquake/ off`.

### Read-only `/db`

1. As a MongoDB administrator, create a user with only `readAnyDatabase`:

   ```javascript
   use admin
   db.createUser({ user: 'inspector', pwd: passwordPrompt(), roles: [{ role: 'readAnyDatabase', db: 'admin' }] })
   ```

2. Set `MONGO_INSPECT_URI` in nijika's environment: the `MONGO_URI` form with the
   `inspector` credentials and `?authSource=admin`.
3. Add `db` to nijika's `commands`, restart and register commands.

Startup refuses an account with any write action. `/db` shows bot admins every guild
database, message content included, and logs each read without results.

## Recovery

### Database recovery

- Transient MongoDB failures retry every `MONGO_RECOVERY_INTERVAL_MS`; recovered
  guilds get their repositories and scheduled jobs back without a restart.
- Refused connections: restore MongoDB or its network route. Authentication or other
  persistent failures: fix the cause, then restart the bot.
- Lost or corrupted data: restore an LCM backup set (below).

### Backups

LCM's backup policy for the `pleiades` resource takes a `mongodump --gzip` of every
database with users and roles, plus the state directory's `data`, with a SHA-256
manifest. A real restore is `lcm resource action pleiades restore --backup-id <id>`:
it stops the bots, keeps a `pre-restore` set and starts them again. Add
`--restore-users --confirm pleiades` only to recover MongoDB accounts.

Run a restore drill quarterly, and after a MongoDB or schema upgrade, without
touching production:

1. `lcm get backups pleiades` and pick the newest set marked restorable;
   `lcm resource action pleiades restore --backup-id <id> --dry-run` shows the plan.
2. As root, copy the set's `*-mongodb.archive` and `manifest.json` to a scratch
   directory and compare `sha256sum` with the manifest.
3. Start a throwaway `mongod --dbpath <empty dir> --port 27099` of the production
   MongoDB version, run `mongorestore --gzip --archive=<file> --port 27099`, and
   compare a few guild databases' collection counts with production.
4. `tar -tf <set>/*-files.tar | head` must list the attachment archive.
5. Stop the throwaway server, delete the scratch directory, record the date and set.

### Rebuild from scratch

When the host is lost, restore in this order (bots wait for MongoDB):

1. Provision a Linux host with MongoDB and LCM, and join it to the tailnet.
2. Restore the MongoDB data from the newest LCM backup set or the
   [migration tool](../tools/migration/README.md) export, including MongoDB users.
3. Recreate the configuration and secrets listed under
   [where things live](#where-things-live).
4. Grant LCM the `fonts` input, apply the [LCM document](#lcm-document) and deploy
   `main`; check each instance's journal.
5. Run `npm run register` from a checkout with the same `config.json` files.
6. Re-create the `tailscale serve` path and point the Windows caller at the new host.

Anything missing from a backup, such as deleted attachments, cannot be recovered from
Discord.

## Reference deployment

The production host's choices; another deployment may differ.

### Instances and ports

LCM runs nijika, tomori, konata and msg-archive; gopher is not deployed. Nijika and
Tomori serve the earthquake alert API on 4000 and 4001, konata the notification relay
on 4100, and msg-archive only `/healthz` on 4101.

### Backup schedule

| Item      | Setting                                                                                     |
| --------- | ------------------------------------------------------------------------------------------- |
| Policy    | `pleiades-backup`                                                                           |
| Schedule  | Daily 03:30 Asia/Taipei; up to 3 retries 1–10 min apart; a missed run runs once             |
| Retention | The newest set of each of the last 7 days and 4 weeks                                       |
| Location  | `/var/backups/lcm-services/pleiades/<id>/` on the host, root only                           |
| Alerts    | A failed backup notifies LCM's `discord` target                                             |
| MongoDB   | The `mongodb-pleiades` service; restore-drill binaries in `/opt/pleiades-mongo/runtime/bin` |

### Where things live

Values are never in the repository.

| Item                                           | Location                                                                                   |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Shared environment (`MONGO_URI`, logging)      | `/etc/pleiades/env`                                                                        |
| Per-bot tokens, API keys, ports                | `/etc/pleiades/<bot>.env`; tokens can be regenerated in the Discord developer portal       |
| Bot `config.json`                              | `/etc/pleiades/<bot>.json`                                                                 |
| LLM and CWA API keys                           | The provider consoles and opendata.cwa.gov.tw                                              |
| `EARTHQUAKE_ALERT_KEY` (caller copy)           | The key file beside the Windows caller script                                              |
| `NOTIFY_API_KEY` (caller copy)                 | The calling service's own secret store                                                     |
| MongoDB users and the `/db` inspector password | MongoDB itself (restored with `--restore-users`); MongoDB config in `/etc/pleiades-mongo/` |
| Bot state (attachment archive, avatars, logs)  | `/var/lib/pleiades`; avatar images are not in Git, so keep your own copy                   |
| Database backups                               | LCM backup sets (`lcm get backups pleiades`)                                               |

### Known gaps

- No off-host backup copy: losing the host loses every backup set.
- No heartbeat check confirms that backups still run.
- No LCM policy notifies when health turns `down` or `degraded`.
- No restart limit: LCM's unit template does not support one.
