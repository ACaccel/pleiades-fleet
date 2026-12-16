English | [繁體中文](../zh-TW/ops/runbook.md)

# Runbook

Day-to-day operator tasks, recovery and rebuilding the deployment. Building and
running releases is in [deployment](deploy.md); host transfer is in the
[migration runbook](../../tools/migration/README.md).

## Pre-deploy smoke

With a real bot `.env` and network access:

```bash
npm run smoke                     # nijika by default
npm run smoke -- --bot konata
SMOKE_TIMEOUT_MS=60000 npm run smoke -- --bot tomori
```

It validates the environment, pings MongoDB with the configured credentials and logs in to Discord. Each step times out after 30 seconds; a failure names the step and exits 1. It does not exercise commands, plugins or HTTP routes.

## Database recovery

- Transient MongoDB failures retry every `MONGO_RECOVERY_INTERVAL_MS`; recovered
  guilds get their repositories and scheduled jobs back without a restart.
- Refused connections: restore MongoDB or its network route. Authentication or
  other persistent failures: fix the cause, then restart the bot.
- Lost or corrupted data: restore a backup set from [LCM](https://github.com/ACaccel/LCM), the separate deployment project; see [backups](#backups).

## Crash loops and alerts

- Logs are files under `LOG_DIR` (see [deployment](deploy.md#instance-settings));
  the journal holds only startup and fatal errors.
- systemd restarts a bot 5 s after it exits non-zero, without a start limit, so a
  crash loop never reaches `failed`. Watch it with
  `systemctl show -p NRestarts pleiades@<bot>` and the journal.
- A hung bot keeps running: only [`/healthz`](deploy.md#health-and-alerts) notices.
  Point LCM's checks at it (an `http` check instead of `tcp`; msg-archive needs a
  granted port in `HEALTH_PORT`) with `threshold: 2`.
- LCM sends no alert when health turns `down`; add a policy that notifies on
  `health.changed` (statuses `down`, `degraded`) for `pleiades`, and restart limits
  once LCM's unit template supports them.
- A disabled plugin leaves the bot healthy but posts a notice in each debug channel;
  fix the cause from the error log and restart.

## Notification relay

1. Generate a key with `openssl rand -hex 32`.
2. Set `NOTIFY_API_PORT=<free port>` and the [keys](../guides/notification-relay.md#keys) in konata's
   environment; give each caller its key through that service's own secret store.
3. Add the route to `notificationRoutes` in konata's `config.json` and let konata
   view, post and embed links in that channel.
4. Restart konata and look for `notification relay API is listening on 127.0.0.1:<port>`.

To rotate the key, change both sides and restart; to disable, remove the port and restart. What a caller sends is in [sending notifications](../guides/notification-relay.md).

## Daily digest

Konata posts the operator digest (`ops_digest` in its [configuration](../configuration.md#feature-blocks)) at `time`: a daily card, plus a weekly card on `weeklyOn`. Each period posts once, even across restarts; a run missed while konata was down posts on its next start that day, and a failed run retries twice, 15 minutes apart. It needs `usage.hubGuildId` on every covered bot, `LOG_DIR` for the health block, and view, post and attach rights in the channel. Bots appear by personality key (`nijika`, `tomori`, `konata`), sorted by it; an entry from an older release shows its Discord username until that bot restarts. The daily card lists only what needs action, one line each: unexpected restarts with their local time, disabled plugins, failed interactions with a trace id, error-level log lines with their top components (interaction failures are not counted again), feed accounts unreadable all day, unreadable usage and a bot that stopped reporting. Below that each bot gets its own line: its status mark, interactions with the change from the day before, distinct users across its guilds (`—` on days imported from logs), its guilds with activity out of all it lists, and its error-level lines; a bot that records no usage shows only its errors. The weekly card adds availability, a next step where one is obvious, a health table and a usage table as images (the usage table has one section per bot: a total row, then that bot's guilds) whose alt text carries the same numbers (posted as text when an image cannot be drawn), up to three highlights and the inactive guilds.

To check it on demand, load konata's environment and `config.json` as for the [one-off tools](../../tools/migration/one-off/README.md#running-a-tool), as a user that can read the log tree: `npm run ops-digest -- [--weekly] [--today <YYYY-MM-DD>]` prints the card for the day (or week) before `--today`, and `--post` also sends it. A manual run records nothing, so the scheduled post still happens.

## Earthquake alerts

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
5. Install the [Windows caller](../../tools/earthquake-alert/windows/README.md) with
   the URL `https://<server>.<tailnet>.ts.net/earthquake/alerts` and the key, then
   press the app's test button: a `result=test` log line confirms the path without
   posting.
6. Set `CWA_API_KEY` for CWA reports. On Tomori, managers then enable each feed and
   pick a channel in `/settings`; both start off.

To disable, remove the port, restart and run
`sudo tailscale serve --set-path /earthquake/ off`.

## Read-only `/db`

1. As a MongoDB administrator, create a user with only `readAnyDatabase`:

   ```javascript
   use admin
   db.createUser({ user: 'inspector', pwd: passwordPrompt(), roles: [{ role: 'readAnyDatabase', db: 'admin' }] })
   ```

2. Set `MONGO_INSPECT_URI=mongodb://inspector:<password>@127.0.0.1:27017/?authSource=admin`
   in nijika's environment.
3. Add `db` to nijika's `commands`, restart and register commands.

Startup refuses an account with any write action. `/db` shows bot admins every
guild database, message content included, and logs each read without results.

## Backups

LCM's `pleiades-backup` policy backs up the `pleiades` resource:

| Item      | Setting                                                                              |
| --------- | ------------------------------------------------------------------------------------ |
| Schedule  | Daily 03:30 Asia/Taipei; up to 3 retries 1–10 min apart; a missed run runs once      |
| Content   | `mongodump --gzip` of every database with users and roles; the state dir's `data`    |
| Retention | The newest set of each of the last 7 days and 4 weeks                                |
| Location  | `/var/backups/lcm-services/pleiades/<id>/` on this host, root only, SHA-256 manifest |
| Alerts    | A failed backup notifies LCM's `discord` target; no heartbeat check is set           |

There is no off-host copy, so losing the host loses every backup. Copy the newest set
off the host daily (for example a root timer running `restic` or `rsync` over
`/var/backups/lcm-services/pleiades`).

### Restore drill

Quarterly, and after a MongoDB or schema upgrade, without touching production:

1. `lcm get backups pleiades` and pick the newest set marked restorable;
   `lcm resource action pleiades restore --backup-id <id> --dry-run` shows the plan.
2. As root, copy the set's `*-mongodb.archive` and `manifest.json` to a scratch
   directory and compare `sha256sum` with the manifest.
3. Start a throwaway `mongod --dbpath <empty dir> --port 27099` from
   `/opt/pleiades-mongo/runtime/bin`, run `mongorestore --gzip --archive=<file>
--port 27099`, and compare a few guild databases' collection counts with production.
4. `tar -tf <set>/*-files.tar | head` must list the attachment archive.
5. Stop the throwaway server, delete the scratch directory, record the date and set.

A real restore is `lcm resource action pleiades restore --backup-id <id>`: it stops
the bots, keeps a `pre-restore` set and starts them again. Add
`--restore-users --confirm pleiades` only to recover MongoDB accounts.

## Dependency overrides

- `undici`: recheck the security override on each discord.js upgrade and remove it
  once upstream includes the fix. It is also a direct dependency (the HTTP client's
  address guard); keep both specs equal, or npm refuses the install.

Run `npm explain <package>` before adding an override.

## Rebuild from scratch

Use this when the host is lost. Steps:

1. Provision a Linux host with MongoDB (the `mongodb-pleiades` service) and LCM, and
   join it to the tailnet.
2. Restore the MongoDB data from the newest LCM backup set or the
   [migration tool](../../tools/migration/README.md) export, including MongoDB users.
3. Recreate the configuration and secrets listed below.
4. Grant LCM the `fonts` input, apply the [LCM document](deploy.md#lcm-document) and
   deploy `main`; check each instance's journal.
5. Run `npm run register` from a checkout with the same `config.json` files.
6. Re-create the `tailscale serve` path and point the Windows caller at the new host.

Where each secret and setting lives (values are never in the repository):

| Item                                           | Location                                                                                   |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Shared environment (`MONGO_URI`, logging)      | `/etc/pleiades/env` on the host                                                            |
| Per-bot tokens, API keys, ports                | `/etc/pleiades/<bot>.env`; tokens can be regenerated in the Discord developer portal       |
| Bot `config.json`                              | `/etc/pleiades/<bot>/config.json`                                                          |
| LLM and CWA API keys                           | The provider consoles and opendata.cwa.gov.tw                                              |
| `EARTHQUAKE_ALERT_KEY` (caller copy)           | The key file beside the Windows caller script                                              |
| `NOTIFY_API_KEY` (caller copy)                 | The calling service's own secret store                                                     |
| MongoDB users and the `/db` inspector password | MongoDB itself (restored with `--restore-users`); MongoDB config in `/etc/pleiades-mongo/` |
| Bot state (attachment archive, avatars, logs)  | `/var/lib/pleiades`; avatar images are not in Git, so keep your own copy                   |
| Database backups                               | LCM backup sets (`lcm get backups pleiades`)                                               |

Restore order: MongoDB first (bots wait for it), then configuration, then deploy.
Anything missing from a backup, such as deleted attachments, cannot be recovered
from Discord.
