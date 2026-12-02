# Operations

For building, running and rolling back the bots, see [LCM release](lcm-release.md).

For X, Bahamut and YouTube targets and filters, see
[feed configuration](../configuration.md#feed-subscriptions).

For `/gay` archive inputs, daily score persistence and fallback behavior, see
[daily fun readings](../fun-readings.md). No archive setup is required to use its
basic reading; score snapshots expire automatically.

## Social feeds

Enable each desired platform in `social_feed.platforms`, re-register slash
commands and restart the bot when upgrading to the private editor and new
platforms. Existing subscriptions require no destructive data migration.
Source requests are shared within each bot
process, not across bots; default polling remains five minutes.

Use `/feed subscribe` or the filter menu in `/feed list` to edit
filters, then Save; **Remove** in `/feed list` deletes one subscription. Repeating subscribe preserves an existing cursor. Cancel,
10-minute expiry or restart discards an unsaved draft. Check destination access
and bot posting permissions if Save fails.

For X/Bahamut backlog recovery, follow the
[cursor limits](../configuration.md#bahamut-subscriptions). YouTube uses
[bounded snapshot tracking](../configuration.md#snapshot-delivery-limits): new
subscriptions do not backfill, and downtime beyond the source/retention window
can lose events. A crash or database failure between Discord delivery and tracking
persistence can duplicate a notification. Filter edits do not replay excluded
history; do not remove and recreate subscriptions to recover backlog.

## Command logs

For Tomori and Nijika per-server destinations, feature scopes, permission recovery and
settings database failures, see [server settings](../tomori-settings.md). Reboot
notices use the saved debug destination; the command-log feature switch controls
command log messages, while a configured debug destination also receives system
notices. The reboot notice is a status card with one marked line per startup check:
the guild database (connected, still retrying, or unavailable with its error code),
the server settings (loaded or still retrying) and the number of loaded commands;
its colour follows the worst check. Giveaway and temporary-role schedulers that
cannot read their stored jobs at startup post the same kind of card.
Public language/time-zone edits apply to subsequent guild work, including
scheduled execution. A process restart clears entertainment cooldowns and
in-memory moderation polls; their settings remain persisted.

For command log contents, language and suppression behavior, see
[the configuration reference](../configuration.md#common-bot-settings).

## Role and posting commands

See [role and posting configuration](../configuration.md#roles-and-posting) for
temporary-role limits, early cancellation, level-role synchronization and signed
posting. For retired command IDs, follow the
[role and talk migration](../upgrading.md#role-and-talk-command-migration) before
deployment and command registration.

## Host migration

Follow the [migration runbook](../../tools/migration/README.md) for host transfer and cutover.

## Database backups

LCM backs up MongoDB; see [LCM release](lcm-release.md#operation).

## Recording removal rollout

Follow the [recording removal checklist](../upgrading.md#recording-removal-rollout)
when upgrading an older deployment.

## Pre-deploy smoke

Before release promotion, run with a real bot `.env` and network access:

```bash
npm run smoke                     # defaults to nijika
npm run smoke -- --bot konata
SMOKE_TIMEOUT_MS=60000 npm run smoke -- --bot tomori
```

The check validates environment values, authenticated MongoDB `admin.ping` (when
configured), and Discord login against `CLIENT_ID`. Steps time out after 30 seconds;
failure reports the step and exits with status `1`. It runs separately from CI and
does not exercise commands, plugins, or HTTP routes.

## Notification relay

To enable konata's [notification relay API](../configuration.md#notification-relay-api):

1. Generate a key with `openssl rand -hex 32`.
2. Add `NOTIFY_API_PORT=<port>` and `NOTIFY_API_KEY=<key>` to `src/bot/konata/.env`.
   Pick a free local port that no other bot uses (nijika's `EARTHQUAKE_ALERT_PORT`,
   for one). Give the same key to the calling service through its own secret store,
   never through Git.
3. Add the route to `notificationRoutes` in `src/bot/konata/config.json` and make
   sure konata can view, post and embed links in that channel.
4. Restart the konata instance ([LCM release](lcm-release.md#operation)). Startup
   rejects a port without a key of at least 32 characters and a malformed route
   block.
5. Check the startup line `notification relay API is listening on 127.0.0.1:<port>`
   in the instance journal.

The API listens on `127.0.0.1` only. To rotate the key, change both sides and
restart konata; to disable it, remove `NOTIFY_API_PORT` and restart.

## Earthquake alerts

To enable Nijika or Tomori's [early-warning API](../configuration.md#early-warning-api) for the
地牛Wake Up! app on a Windows machine in the same tailnet:

1. Generate a key with `openssl rand -hex 32`.
2. In `src/bot/nijika/.env`, remove the retired `PORT` and add
   `EARTHQUAKE_ALERT_PORT=4000` and `EARTHQUAKE_ALERT_KEY=<key>`. Any free local port
   works; use the same port in the `tailscale serve` step.
3. Optionally set the role-ping threshold in `src/bot/nijika/config.json`, for example
   `"earthquake_alert": { "ping_min_local_intensity": "5-" }`; without it the role is
   pinged from local intensity 4 (see
   [the configuration reference](../configuration.md#early-warning-api)).
4. Publish the API to the tailnet only (HTTPS, prefix stripped), then check the
   mapping with `tailscale serve status`. Its output shows the full URL,
   `https://<server>.<tailnet>.ts.net/earthquake/`; the Windows caller needs that URL
   with `alerts` appended:

   ```bash
   sudo tailscale serve --bg --set-path /earthquake/ http://127.0.0.1:4000
   ```

5. Restart the nijika instance ([LCM release](lcm-release.md#operation)). Startup
   rejects a port without a key of at least 32 characters and a malformed
   `earthquake_alert` block. Check the startup line
   `earthquake alert API is listening on 127.0.0.1:4000` in the instance journal.
6. On Windows, install the scripts, the `earthquake-alert.config.json` holding
   `https://<server>.<tailnet>.ts.net/earthquake/alerts` and the key file, and point the app at
   `earthquake-alert.cmd` as described in
   [the Windows guide](../../tools/earthquake-alert/windows/README.md), then press the
   app's test button. A `result=test` request in nijika's log, and a success box on
   Windows, confirm the whole path without posting to Discord.

For Tomori, use its own `.env`, unused local port, proxy path and caller key/URL
instead of the Nijika values above, then restart the tomori instance.
Set `CWA_API_KEY` for reports. In Tomori's `/settings` > **Earthquake notifications**,
select a destination and enable each required feed; the warning role may be empty.
Both feeds start off on every server, and CWA reports never mention anyone.
Use separate caller/proxy routes when both bots receive warnings.

To rotate the key, change `.env` and the Windows key file, then restart the selected bot; to
disable the API, remove `EARTHQUAKE_ALERT_PORT`, restart, remove the serve path with
`sudo tailscale serve --set-path /earthquake/ off` and confirm with
`tailscale serve status`.

## Temporary moderation

For persistent thread-owner controls on Tomori and Nijika, use
[`/thread ban`, `/thread allow`, and `/thread list`](../thread-moderation.md);
members can start [`/thread voteban`](../thread-moderation.md#vote-bans).
Replacement accounts can use `/thread claim`; the server's
[claim reviewers](../thread-moderation.md#claim-reviewers) (its managers unless
listed in `/settings`) approve through DM, and configured admins use
`/thread manager` for direct grants and revocation. See
[DM review](../thread-moderation.md#delegated-management-and-dm-review) for delivery failures.

A passed `/ban_user` vote times the target out, or, when the bot cannot (server
admins, the owner, a role above the bot's, or a refused timeout), bans their
messages: the bot deletes every new message they send in that guild and
suppresses configured/self-hosted LLM auto-replies, even if deletion fails.
Either way the bot ignores their interactions in that guild until the
punishment ends. Bots and configured bot admins are exempt. Message bans need
**Manage Messages** at server level; with neither it nor a possible timeout,
the vote is refused. A Discord timeout can be lifted in Discord, but the
bot-enforced restrictions run their course; restarting the bot does not end
them on Tomori and Nijika, whose punishments are stored with the vote (see
[moderation-vote preferences](../tomori-settings.md#moderation-vote-preferences)).
Personalities without server settings keep them in memory only, so a restart
ends them early.

## Dependency overrides

Recheck the `undici: ^6.27.0` security override on each Discord dependency upgrade;
remove it when the upstream pin includes the fix. Run `npm explain <pkg>` before
adding overrides.

The `vitest`-scoped `tinypool: 2.1.2` override fixes prototype-pollution and
code-execution advisories in the test worker pool. Keep it scoped to Vitest and
remove it when a Vitest upgrade permits a patched version without an override.
The lockfile also updates `proxy-addr` and `source-map-js` to patched releases
within their existing dependency ranges.

## Database recovery

Transient failures retry in the background using
[`MONGO_RECOVERY_INTERVAL_MS`](../configuration.md); recovered guilds regain their
repositories and jobs. Match giveaway error IDs to connection logs. Restore MongoDB
or its network route for refused connections; fix authentication/authorization or
other persistent failures, then restart the bot. To recover lost or corrupted data,
restore an LCM backup ([LCM release](lcm-release.md#operation)).

## Message archive maintenance

Use [archive operations](../message-archive.md) for health, capacity, owner recovery,
the full backup and the periodic schedule through `/archive` in the configured guild
debug channel; only users in msg-archive's `admin` list can use it. Local tests do
not authorize a production backup. Whole-database
transfer remains in the [migration runbook](../../tools/migration/README.md).

Start a [full backup](../message-archive.md#full-backup) with `/archive backup` and
confirm once. Its public panel updates every ten seconds and offers **Stop** and
**Gap details**; a stopped or failed backup offers **Resume**, which keeps the cutoff
and checkpoints. A backup interrupted by a restart continues automatically.
`/archive status` shows the latest results, coverage, live capture and capacity.

Periodic scans are disabled until explicitly enabled per guild. After the first
full backup, use [`/archive schedule enabled:true minutes:60`](../message-archive.md#periodic-schedule)
to save an interval and enable scanning in one command. Repeating saved settings
preserves the next due time. Disabling it leaves live capture and full backups
available and pauses history or reaction pagination at a safe boundary. After three
consecutive failed passes the debug channel gets one notice; check the worker log.
