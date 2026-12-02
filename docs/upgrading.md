# Upgrade notes

## `/random_restaurant` removal

The command's upstream recommendation service returns HTTP 500 for every request,
so `/random_restaurant` is removed, along with its `random_restaurant.apiUrl`
setting and its entertainment switch and cooldown in `/settings`.

1. Remove `random_restaurant` from each bot's `commands` and delete the
   `random_restaurant` block from `config.json`. A bot that still lists it starts
   normally and logs a warning that the command name is unknown, but
   `npm run register` stops with `Unknown command in config.commands` until the
   name is removed.
2. Deploy, then run `npm run register` (one bot: `npm run register -t <bot>`) so
   Discord drops the command.
3. No database change is needed. Stored server settings that still contain a
   `random_restaurant` preference keep loading; it is ignored and dropped at the
   next save, and the schema version stays at 10, so rollback needs no restore.

## `/role sync` permission and availability

- **Who.** `/role sync` needs **Manage Roles** or a configured bot admin; other
  members get a private refusal. Refusals and failures are private, and only the
  sync summary is posted publicly.
- **Availability.** Bots without a valid `level_roles` block (Tomori) no longer
  register `/role sync`. Re-register each bot that enables `role` (`npm run
register -t <bot>`) so Discord drops it; until then the subcommand answers
  that level roles are not configured.

## `/change_avatar` permissions and cooldown

`/change_avatar` changes the bot account's avatar in every server, so it is no
longer open to every member.

- **Who.** Bot admins and members with **Manage Server**. Anyone else gets a
  private refusal. The command registers with Manage Server as its default
  permission, which server admins can override under Server Settings →
  Integrations; the handler checks again on every run.
- **Cooldown.** One change per bot account every ten minutes, across all
  servers. Refusals, including Discord's own rate limit, are private; only a
  successful change is announced in the channel.
- **Commands.** Re-register each bot that enables `change_avatar` (`npm run
register -t <bot>`) so Discord applies the new default permission. Until then
  the runtime check already protects the command.

## E-Hentai gallery reader (server settings schema version 10)

E-Hentai links (`e-hentai.org/g/<gid>/<token>/` and single-page `/s/` links)
now open the [gallery reader](configuration.md#gallery-readers) in
age-restricted channels.

- **Configuration.** A `social_link_preview.providers` list in `config.json`
  must include `ehentai`, or the deployment capability withholds it.
- **Existing servers.** Deploying upgrades stored server settings to version 10
  on read, adding `ehentai` to the preview providers once while keeping other
  choices, revisions and history. Managers can remove it in `/settings`
  afterwards. New servers get it by default.
- **Commands.** No command re-registration is needed.
- **Rollback.** An earlier release refuses version-10 records, so rolling back
  stops server settings from loading until this release is restored or the
  database is restored from a backup taken before the upgrade. It also answers
  E-Hentai reader buttons as inactive.

## `/ban_user` message bans

A passed `/ban_user` vote against a member Discord timeouts cannot reach (server
admins, the owner, a role above the bot's) or whose timeout Discord refuses now
bans their messages instead: the bot deletes their new messages in that server
for the vote's duration. Every punishment also blocks the member's interactions
with that bot until it ends, and bot admins can no longer be voted on (see
[moderation-vote preferences](tomori-settings.md#moderation-vote-preferences)).
No settings migration and no command re-registration are needed.

- **Permission.** Message bans need **Manage Messages** at server level. Votes
  against members the bot can neither time out nor message-ban are refused.
- **Records.** Passed `moderation_votes` records gain `punish_mode` and
  `punished_until`; older records have neither and restore nothing.
- **Rollback.** The previous release ignores the new fields, so message bans and
  interaction blocks in force stop at rollback, and votes against untouchable
  members are refused again.

## Thread claim reviewers (server settings schema version 9)

`/thread claim` review cards no longer go to the bot's `config.admin` users. They
go to each server's [claim reviewers](thread-moderation.md#claim-reviewers): by
default its managers (the owner and members with Manage Server), or on Tomori and
Nijika the members and roles a manager lists in `/settings`. Bot admins decide
only as reviewers. Deploying upgrades stored server settings to version 9 on read,
adding empty reviewer lists without changing other choices, revisions or history,
so every server starts with its managers as reviewers. No command re-registration
is needed.

Requests still pending at deploy were sent to the bot admins; those admins can
still decide them from their cards, and server reviewers cannot.

An earlier release refuses version-9 records, so rolling back stops server
settings from loading until this release is restored or the database is restored
from a backup taken before the upgrade. Cards sent after the upgrade stop working
after a rollback, because the earlier release lets only bot admins decide and
they did not receive them.

## `/ban_user` button votes

Tomori and Nijika's `/ban_user` polls use **Yes** / **No** / **Cancel vote**
buttons on a Components V2 card instead of 👍 reactions, and pass with at least n
valid yes votes and more yes than no (see
[moderation-vote preferences](tomori-settings.md#moderation-vote-preferences)).
Thread vote cards and thread claim DM cards also become Components V2 containers.
No settings migration and no command re-registration are needed.

- **Polls open at deploy.** Their `moderation_votes` records have no
  `ballot_mode`, so they are judged from their 👍 reactions under the previous
  rule, with the result posted as a reply as before. They end within ten minutes.
- **Thread votes and claim cards open at deploy.** Their embed cards switch to
  Components V2 on the next ballot, cancellation, result or decision; their
  buttons keep working.
- **Rollback.** The previous release reads the new records, but it judges a
  button poll from 👍 reactions it no longer has, so open button polls are
  cancelled without a timeout, and their buttons stop answering. It cannot edit
  a card already converted to Components V2: a ballot on such a thread vote card
  fails with an error, the result is posted as a new message, and a claim
  decision is saved but leaves the DM cards unchanged. Let open votes finish
  before rolling back.

## Giveaway entry button

New giveaways are entered with the card's button instead of a 🎉 reaction; a second
press withdraws. Giveaways already running keep their 🎉 reactions and are drawn from
the reactions and button entries together, so no action is needed. Each existing
announcement turns into the new card when it is drawn or cancelled.

## Node.js 24

`.nvmrc` pins Node.js 24.22.1 (npm stays 10.9.2 for the project runtime). Run
`bash scripts/setup-env.sh` to install it next to the old runtime under `.runtime/`.
Bots also gain
`PLEIADES_CONFIG_FILE`, `PLEIADES_DATA_DIR`, `PLEIADES_BOT` and the
[LCM release](contributing/lcm-release.md); existing settings and paths are unchanged.

## Official Node.js runtime

Follow [local setup](contributing/local-setup.md) to install the exact `.nvmrc`
version independently of Conda. Fonts move to a separate `.conda-fonts` prefix;
keep legacy runtimes while old units reference them. Existing traffic displays
retain `UTC` for zero offset across the official runtime's Intl data changes.

## Project rename to Pleiades

BotFleet is now Pleiades; the repository is `ACaccel/pleiades-fleet`. Identifiers
changed, and the old names are not recognised:

| Old                                                   | New                                            |
| ----------------------------------------------------- | ---------------------------------------------- |
| `BOTFLEET_CONDA_PREFIX`, `BOTFLEET_READY_FILE`        | `PLEIADES_CONDA_PREFIX`, `PLEIADES_READY_FILE` |
| `.git/botfleet-migration`                             | `.git/pleiades-migration`                      |
| `%LOCALAPPDATA%\BotFleet` (Windows earthquake caller) | `%LOCALAPPDATA%\Pleiades`                      |

Database contents and Discord data are unaffected.

1. Update the checkout and, if desired, rename the host paths (checkout, MongoDB
   runtime directory, `.git/botfleet-migration`). Update every moved path in
   `mongod.conf` and `tools/migration/config.json`.
2. Conda environments embed absolute paths: after moving one, delete it and rebuild
   with `bash scripts/setup-env.sh` or `bash scripts/setup-mongo.sh <prefix>`.
3. A moved checkout keeps a stale `core.hooksPath`; run
   `git config --local --unset core.hooksPath` and `sh scripts/install-hooks.sh`.
4. Replace `BOTFLEET_CONDA_PREFIX` with `PLEIADES_CONDA_PREFIX` in any shell profile.
5. On each Windows alert host, move `%LOCALAPPDATA%\BotFleet` to
   `%LOCALAPPDATA%\Pleiades`, replace `earthquake-alert.cmd` and `earthquake-alert.ps1`
   with the current versions, and point the warning app at the moved script. The
   previous script still reads its key from `%LOCALAPPDATA%\BotFleet` and fails with
   `setup-error`. Then run the app's test, as in the
   [caller guide](../tools/earthquake-alert/windows/README.md#測試).

## Earthquake early-warning API

Nijika's unauthenticated webhook is retired: `GET /discord/` and
`POST /discord/earthquake` no longer exist, and nijika no longer reads `PORT` or
requires it at startup. Early warnings now arrive on the
bearer-protected, loopback-only [`POST /alerts`](configuration.md#early-warning-api)
with the alert's values, which nijika renders as an alert message.

1. Replace the old caller: whatever called `/discord/earthquake` must be switched to
   the [Windows caller script](../tools/earthquake-alert/windows/README.md); a request
   without the new body and key is rejected.
2. In `src/bot/nijika/.env`, remove `PORT` and add `EARTHQUAKE_ALERT_PORT` and
   `EARTHQUAKE_ALERT_KEY`. A leftover `PORT` is ignored. Without
   `EARTHQUAKE_ALERT_PORT` the API stays off; CWA reports are unaffected.
3. Follow the [operator steps](contributing/operations.md#earthquake-alerts) to expose
   the port through `tailscale serve`, redeploy, and test from the warning app.

Alerts now post to every guild with an `earthquake` channel, also without an
`earthquake` role, and ping the role only from local intensity 4; set
[`earthquake_alert.ping_min_local_intensity`](configuration.md#early-warning-api) in
nijika's `config.json` to change that.

## Nijika server settings

Deploy and restart Nijika, then run `npm run register -t nijika` to publish
`/settings`. The command is included automatically even if `commands` omits it.
The first startup seeds existing servers' supported preferences and destinations
once; later joins receive safe defaults. After seeding, edit those preferences in
the panel rather than `config.json`. Tomori's saved settings are unaffected:
records and migration inventories are keyed by application ID.

Remove `auto_reply.luckyReplies` from both Nijika and Tomori deployment
configuration before restarting: targeted member replies are retired, and startup
validation rejects the removed key. Existing stored `autoReply.lucky` preferences
are discarded automatically when read. Keyword replies, random `[*]` replies,
dice and special reactions are preserved. Optional `guild_settings` operator
limits use the same contract as Tomori. Nijika moderation votes now
follow the [panel voter-role policy](tomori-settings.md#moderation-vote-preferences),
including no role ping by default and no message-deletion fallback when a timeout
is refused. Remove the unused `guilds.<id>.roles.ban_user` mapping and use the
moderation form to restrict voters.

Include Nijika's application-ID control database in backups and MongoDB grants.
Social-feed subscriptions, earthquake configuration and level-role sync keep
their existing controls; feed and earthquake background posts still use the
deployment language. See [server settings](tomori-settings.md) for migration,
permissions and recovery details.

## Announcements (server settings schema version 8)

Deploying Tomori or Nijika upgrades stored server settings to version 8 on read,
adding the `announcements` feature switch, on for every stored server, and an empty
[publisher role list](tomori-settings.md#announcement-preferences) without changing
other choices, revisions or history. Add `announce` to the bot's `commands` list
(the examples include it) and run `npm run register -t <bot>` to publish
[`/announce`](announcements.md). Posts are stored in each guild database's new
`announcements` collection, created on first use with a TTL index; the deployment
account needs the write access it already has to guild databases.

An earlier release refuses version-8 records, so rolling back stops server settings
from loading until this release is restored or the database is restored from a
backup taken before the upgrade. It also ignores the `announcements` collection, so
posts scheduled before the rollback are not published; they become `missed` (or
publish late within 24 hours) once this release returns.

## Timed thread vote bans (server settings schema version 7)

A passing `/thread voteban` now bans for a set length instead of permanently;
`/thread ban` stays permanent. Deploying Tomori or Nijika upgrades stored server
settings to version 7 on read, adding the thread vote ban length (default 24
hours, at most one week) without changing other choices. The settings page now
edits thread vote voter roles in a separate form. No command re-registration is
needed.

Vote bans applied before this release were stored as permanent bans, which
cannot be told apart from `/thread ban`; they stay until `/thread allow`. Votes
still running at deployment ban for 24 hours. See
[vote bans](thread-moderation.md#vote-bans).

An earlier release refuses version-7 records, so rolling back stops server
settings from loading until this release is restored or the database is
restored from a backup taken before the upgrade. It also ignores the new timed
bans, so vote bans applied after the upgrade stop being enforced.

## Thread vote bans

Deploying Tomori or Nijika upgrades stored server settings to version 6 on read,
turning the new `thread_vote` switch on with default
[thread vote preferences](tomori-settings.md#thread-vote-preferences). Rolling
back stops server settings from loading until this release is restored.
Run `npm run register -t <bot>` to publish `/thread voteban`; the command takes
effect only on a bot whose `config.json` enables `thread_moderation` and lists
`thread`. Thread votes use the same `moderation_votes` collection as `/ban_user`.

## Server settings schema version 5 and persisted votes

Deploying Tomori or Nijika upgrades stored server settings to version 5 on read.
Existing moderation-vote preferences gain the fixed threshold mode and a 30%
active share, so `/ban_user` keeps its current threshold until a manager selects
dynamic mode. The moderation page now edits voter roles in a separate form. An
earlier release refuses version-5 records, so rolling back stops server
settings from loading until this release is restored.

`/ban_user` polls are now stored in each guild database's `moderation_votes`
collection, created on first use with a TTL index, and are rescheduled after a
restart. The deployment account needs the same write access it already has to
the guild database. No command re-registration is needed.

## Server settings schema version 3

Deploying Tomori or Nijika upgrades every stored server settings record to
version 3 at startup, adding the nhentai and wnacg preview providers once while
keeping the revision and history. Managers can remove them in `/settings`
afterwards. Each runtime `config.json` with a `social_link_preview.providers`
list must include `nhentai` and `wnacg`, or the deployment capability withholds
them. An earlier release refuses version-3 records, so rolling back after this
upgrade stops server settings from loading until this release is restored.

## Tomori settings schema version 2

Deploy and restart Tomori, then open a new `/settings` panel. Existing version-1
settings upgrade automatically without replacing saved preferences or history.
The added general settings inherit deployment language/time zone; individual
entertainment commands remain enabled with no cooldown. No command re-registration
is needed for these panel changes if `/settings` is already registered.

Tomori moderation votes now use the panel's voter-role policy rather than
`guilds.<id>.roles.ban_user`, which previously only selected a ping role. The new
role list defaults to empty (all current human members, no ping); managers can
restrict it in the moderation form. Other defaults preserve five votes in sixty
seconds and a one-minute timeout. Tomori requires a moderatable target and does
not replace a refused timeout with message deletion. Other personalities retain
their existing behavior except Nijika, which now shares this panel policy.
See [server preferences](tomori-settings.md) for limits.

## Gopher settings API removal

Gopher no longer exposes the settings HTTP API. Remove `settings_api` from its
`config.json` and `GOPHER_SETTINGS_API_KEY` and `PORT` from its `.env`; these fields
are no longer needed by gopher. Deploy the updated code, then follow
[manual configuration and restart](configuration.md#gopher-llm-endpoint)
for subsequent endpoint changes.

## Command review

Unknown IDs in a bot's `commands` now stop startup and `npm run register`, so remove
retired IDs before deploying. These commands are removed without aliases:

| Removed command       | Alternative                                              |
| --------------------- | -------------------------------------------------------- |
| `/get_avatar`         | The user context menu (Apps → get avatar)                |
| `/change_nickname`    | `/change_avatar`, or the bot's server profile in Discord |
| `/list_guild_members` | Discord's member list                                    |
| `/weather_forecast`   | None                                                     |
| `/search_anime_scene` | None                                                     |
| `/bubble_wrap`        | None                                                     |

1. Remove `get_avatar`, `change_nickname`, `list_guild_members`, `weather_forecast`,
   `search_anime_scene` and `bubble_wrap` from each bot's `commands`. Delete the
   `weather_forecast` block from `config.json` and `ACCUWEATHER_KEY` from `.env`;
   neither is read any more.
2. Deploy, then run `npm run register` (one bot: `npm run register -t <bot>`) so
   Discord drops the removed commands.

Buttons, menus and forms on archive panels from before the `/archive` redesign no
longer answer; run `/archive` again.

Behaviour changes in the remaining commands:

- **`/change_avatar`** (open to every member then; see
  [permissions and cooldown](#change_avatar-permissions-and-cooldown)) reads persona images from
  `data/avatars/` instead of an external host; copy each `avatar_file` named in
  [`identity.json`](../src/handlers/commands/change_avatar/identity.json) there
  before deploying.
- **`/level_detail`** drops `left` and `right`. Without options it shows a paged
  leaderboard; `rank` opens the page holding that rank, and `member` shows
  one member's level card.
- **`/giveaway`** limits durations to 1 minute-30 days and draws overdue giveaways
  after a restart instead of discarding them. `/giveaway delete` cancels only your
  own giveaways unless you can manage messages or events, and marks the
  announcement cancelled.
- **`/reply`** records who added each pair. `delete` and `list` answer privately,
  `delete` removes only your own pairs unless you can manage messages, and `list`
  without a keyword lists every keyword.
- **`/traffic user`** answers privately unless `visibility: public` is chosen;
  `top_n` remains only on `emoji` and `sticker`.
- **`/thread claim`** and **`/thread manager`** default `thread` to the current
  thread.
- `/ban_user` and `/roll_call` speak as each bot's persona; Nijika's vote call ends
  with its own line.
- **`/activity`** is rebuilt around buttons: `create` opens a form (optional start
  time, capacity and a `role` limit), members join or withdraw with buttons,
  participants are pinged when sign-ups close and when it starts, and `cancel`
  (organizer or moderators) replaces `delete`. `/activity list` shows open
  activities in channels you can see. Activities posted before this release keep
  working, but their old ✅ reactions are not counted.
- **`/roll_call`** posts a list with a Check in button, takes a `role`, `users` or
  an `activity` (by name, not consumed) and an optional `deadline`, and marks
  absentees when it closes. Roll calls from an activity show attendance on its
  post. The ✅-reaction tally is removed.

- **`/bug_report`** opens a form and creates a ticket in a hub forum instead of
  DMing admins. Before deploying, add a `bug_report.hub` block to Nijika's and
  Tomori's `config.json` (see [configuration](configuration.md)), invite both bots
  to the hub guild with the forum permissions listed there, and create the forum
  tags named in `bug_report.tags`. Without the block the command is disabled.

Register commands again after deploying so Discord shows the new options.

## Grouped slash commands

### Role and talk command migration

Replace `role_message`, `update_role` and `temp_role` in each bot's `commands`
with `role`, listed once. Their new paths are `/role panel`, `/role sync` and
`/role temp create`; `/role temp list` and `/role temp delete` are new. Keep the
`temp_role` configuration block and temporary-role lifecycle plugin. Existing
stored roles and claim buttons remain valid.

`temp_role.maxActivePerMember` defaults to `3` (integer `1`–`50`); new roles have
the `🔔 ` prefix and creation refuses existing names. `level_roles` values must be
role IDs; a role name makes the block invalid and disables `/role sync`.

Remove `talk_signed` from `commands` and enable `talk` once. `/talk` now signs
messages by default; choose `anonymous:true` for the previous unsigned behavior,
which still requires a configured bot admin. The destination channel is optional
and the sender's posting permissions are checked.

After updating configuration, deploy and register the affected bot's commands
again. The role and posting behavior is documented in
[configuration](configuration.md#roles-and-posting).

### Other grouped commands

Related commands now use subcommands. The old standalone slash commands and
configuration IDs have been removed; there are no compatibility aliases.

| Previous commands                                              | New invocation                                                    |
| -------------------------------------------------------------- | ----------------------------------------------------------------- |
| `feed_subscribe`, `feed_unsubscribe`, `feed_list`              | `/feed subscribe`, `/feed unsubscribe`, `/feed list`              |
| `add_reply`, `delete_reply`, `list_reply`                      | `/reply add`, `/reply delete`, `/reply list`                      |
| `activity_create`, `activity_delete`                           | `/activity create`, `/activity delete`                            |
| `giveaway_create`, `giveaway_delete`                           | `/giveaway create`, `/giveaway delete`                            |
| `ai_settings`, `ai_status`                                     | `/ai settings`, `/ai status`                                      |
| `ai_whitelist_add`, `ai_whitelist_remove`, `ai_whitelist_list` | `/ai whitelist add`, `/ai whitelist remove`, `/ai whitelist list` |
| `thread_ban`, `thread_allow`, `thread_list`, `thread_claim`    | `/thread ban`, `/thread allow`, `/thread list`, `/thread claim`   |
| `thread_manager add/remove/list`                               | `/thread manager add/remove/list`                                 |
| `traffic`, `traffic_me`, `traffic_user`                        | `/traffic overview`, `/traffic me`, `/traffic user`               |

1. In each bot's `config.json`, replace the corresponding `commands` entries
   with the root IDs `feed`, `reply`, `activity`, `giveaway`, `ai`, `thread`, and
   `traffic`. Include each enabled root once. A root enables all its actions;
   existing runtime permission checks still apply individually.
2. Restart the affected bots with the updated configuration. Register every bot's
   commands with `npm run register` (one bot: `npm run register -t <bot>`) to
   replace Discord's old entries;
   see [registration and guild-command pruning](contributing/local-setup.md#registering-slash-commands).
3. Review any custom Discord command permissions for the new roots. Discord
   command-level overrides apply to the root, while application authorization
   continues to run inside each action. Update saved instructions and shortcuts.

Options, stored data, button/modal identifiers, and per-action authorization
remain unchanged. `/help` shows root commands; its category and command detail
views list executable paths and options. Its command count counts
registered roots, not individual actions. Internal action modules are not public
command entries. See [configuration](configuration.md) for enabled-command setup.

## Message statistics commands

The statistics commands are rebuilt on the archive's statistics reader. Three
standalone commands are removed without aliases:

| Previous command     | Replacement                                                                                                            |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `/emoji_frequency`   | `/traffic emoji`: `order` replaces `frequency`, `kind` replaces `type`, `range` replaces `last_n_months`; new `source` |
| `/sticker_frequency` | `/traffic sticker`: `order` replaces `frequency`, `range` replaces `last_n_months`                                     |
| `/db_list_message`   | None yet                                                                                                               |

`/traffic` adds `channel` and `apps`, the `90d` and `365d` ranges, and a dashboard
image per reply; `top_n` now stops at the rows a dashboard draws (5 for member,
channel and app rankings, 20 for emoji, 12 for stickers). Reports are
public by default (`visibility: ephemeral` keeps one private); refusals, notices and
errors stay private.

1. Remove `emoji_frequency`, `sticker_frequency` and `db_list_message` from each bot's
   `commands` in `config.json`; keep `traffic`. An unknown ID stops startup.
2. Deploy, then run `npm run register` (one bot: `npm run register -t <bot>`) so
   Discord drops the old commands and shows the new subcommands.

## Thread management controls

`/thread list` now uses private Previous/Next/Refresh buttons; remove its old
`page` option by registering the updated commands. Add `thread` to Nijika's configured command list to enable management
requests reviewed by DM and direct admin grants. Requests use existing
`config.admin` IDs and require no review-channel configuration.

Existing ban documents remain valid; delegated-management fields default to
empty values. The new message-source collection expires source IDs after seven
days. Nijika can now delete attributable public replies from other bots, while
unknown origins and private responses remain outside this mechanism. See
[thread moderation](thread-moderation.md) for scope, recovery and permissions.

For routine updates, see [LCM release](contributing/lcm-release.md); for current
settings, see [Configuration](configuration.md).

## Social feed

The `x_media_feed` block is replaced by `social_feed` and is ignored without a
startup error. Configure `social_feed` as in the
[nijika example](../src/bot/nijika/config.example.json), enable `feed`, and recreate
subscriptions with `/feed subscribe`; old cursors are not migrated. The retired
`xfeedcursors` collection is no longer read and can be dropped.

## Recording removal rollout

Remove `record` from bots' `commands`, stop old processes, start updated bots and
re-register commands to remove `/record` from Discord.

Existing `data/voice_record` files and FFmpeg installations remain; setup no longer
installs FFmpeg. Voice/stage channel text-message backups remain supported.

## Message archive worker and tools

Stop the old msg-archive worker and standalone `msg_backup` processes before
starting the new writer. Upgrade reader bots together: they no longer initialize
archive indexes or receive mutation repositories. The `tools/msg_backup` adapter and
message-only `db` operations are removed; use
[Discord archive controls](message-archive.md#discord-controls). msg-archive always
registers exactly `/archive`, so its `commands` list needs no entry; configure each
guild's debug channel, deploy, and run `npm run register -t msg-archive`.

Periodic history scans default to disabled per guild; enable the schedule after the
first full backup. Existing `backup_interval_minutes` provides only the initial
interval; saved command settings take precedence. See
[schedule controls](message-archive.md#periodic-schedule) and
[capacity and recovery](message-archive.md#capacity-and-recovery).

### Full backup replaces the repair flow

The one-shot repair workflow (plan → apply → verify → accept → rollback) is retired
with its recovery data, and `/archive` is redesigned. After deploying, register
msg-archive's commands again with `npm run register -t msg-archive`.

- **Commands.** `/archive backup`, `/archive status` and
  `/archive schedule [enabled] [minutes]` remain. `/archive jobs`, `/archive plans`
  and `/archive schedule status|enable|disable|interval` are removed: use
  `/archive schedule` without options to show the schedule, `enabled:true|false`
  instead of `enable`/`disable`, and `minutes:<value>` instead of `interval`.
- **Full backup.** `/archive backup` starts a [full backup](message-archive.md#full-backup)
  after one confirmation. It needs no acceptance step and has no rollback; job
  records are pruned automatically to the ten newest finished ones.
- **Access.** `/archive` requires the user to be in msg-archive's `admin` list
  ([configuration](configuration.md#common-bot-settings)); server owners and Manage
  Server holders no longer qualify automatically. Add every operator to `admin`
  before deploying.
- **Notifications.** Periodic passes no longer post progress cards. The debug
  channel gets one notice after three consecutive failed passes and one when a
  pass completes again.
- **Data.** Collections of the old flow (`archive_repair_*`, `archive_journals`,
  `archive_quarantine`, `archive_plan_deletions`, `archive_control_deletions`,
  `archive_bulk_*`, `archive_progress_details`) are no longer read or written and
  can be dropped once backed up.

### Archive runtime settings

`archive_runtime.progress_interval_seconds` is removed; public progress always
refreshes every ten seconds. `archive_runtime` rejects unknown keys, so delete the
key from msg-archive's `config.json` before deploying, or startup fails. Progress snapshots saved by earlier releases
(version 1 or unversioned) are no longer read; their job or run shows no progress
until it saves a new one.

### Message schema 3

msg-archive writes only schema 3 `messages` documents and never reads or converts
earlier ones. A `messages` collection that still has the legacy `messageId_1`
index, holds documents without the schema 3 indexes (`createdTimestamp_1`,
`channelId_1_createdTimestamp_1`), or holds documents of an earlier schema keeps the
guild in capture-only mode, where live events only queue in `archive_inbox`. The
`db archive-legacy-*` rebuild tools have been removed; an archive still in an
earlier schema must be rebuilt with an earlier release's tools before upgrading.

- The Discord message ID is `_id`; field names follow discord.js
  (`author { id, username, globalName, bot }`, `createdTimestamp`,
  `reference.messageId`, `messageSnapshots` …). `guildId`, `channelName`,
  `channelParentId`, `contentHash`, `presence`, `authorKind`, `source`,
  `firstObservedAt` and the attachment `spoiler`/`urlObservedAt` fields are gone.
  See [message documents](message-archive.md#message-documents).
- `archive_revisions` is no longer written. Up to 50 previous versions live in each
  message's `editHistory`; `editHistoryDropped` counts older ones.
- Attachment and Discord media URLs are stored without their expiring signature.
- Channel names, parents and `everyoneCanView` live in `archive_channels`, which
  channel events and live capture now update; deleted channels keep their record.
  `archive_reactions` chunks record their message's `channelId`, and reaction keys
  are the custom emoji ID or the Unicode emoji (no `custom:`/`unicode:` prefix);
  `reactionGenerations` keys add `:0` (normal) or `:1` (burst).
- Bot replies to interactions that no `archive_policy` rule names are now kept as
  interaction records (no content). Add an `exclude` rule for a bot whose command
  use should not be recorded. Policy changes never remove stored messages. See
  [archive policy](configuration.md#archive-policy).
- Progress no longer reports format upgrades or lower-bound counts. A channel whose
  only checkpoint predates per-kind checkpoints is scanned from the start.

`/traffic` reads schema 3; its statistics stay incomplete until the first full backup
completes.

## Deleted-attachment archive layout

Newly archived files are stored at
`data/deleted_attachments/<guildId>/<messageId>/<YYYY-MM-DD_HH-MM-SS>_<name>`
(see [attachment storage](configuration.md#attachment-storage)). Files archived
earlier keep the previous flat `data/deleted_attachments/<guildId>/<localized
timestamp> <name>` naming; they are not moved or renamed, and retention is still
unlimited. No configuration change is required.

## Forum-native feed targets

`/feed subscribe` and `/feed unsubscribe` now use `target` for profile handles or
forum sources. The old `account` option has been removed. Subscribe requires
`target`; unsubscribe keeps it optional for channel/platform removal.
Re-register commands after upgrading to replace the old options. Media and keyword
filters now live in the [private filter editor](configuration.md#feed-subscriptions).
Stored filters remain unchanged; edit an existing subscription and Save to change
its filters without resetting its cursor. X and Bahamut default to `any`, including
text-only posts.
Existing X and Bahamut thread subscription keys/cursors are preserved, so no
subscription data migration is required. See [Bahamut subscriptions](configuration.md#bahamut-subscriptions)
for board new-topic streams, thread new-floor streams, URL resolution and backlog
limits.

## Feed keyword expressions

The filter editor's keyword field accepts [boolean expressions](configuration.md#feed-keyword-filters)
with `AND`, `OR`, `NOT`, `&`, `|`, `!`, parentheses and quotes. Stored keywords need no migration, but one that
contains a whole-word `and`, `or` or `not`, `&`, `|`, a word-initial `!` or balanced parentheses is now
read as an expression; save the text in quotes through the editor to keep a literal
match. A stored keyword that does not parse still matches as one substring. Input
longer than 100 characters is refused instead of truncated.

## YouTube feeds and private filter editor

Re-register slash commands and restart the bot to expose YouTube and the
private editor. `/feed subscribe` now has only required `platform` and `target`
plus optional `channel`; remove `media` and `keyword` from saved command examples.
Enable new platforms explicitly in `social_feed.platforms`; omitted blocks stay
disabled. See [YouTube configuration](configuration.md#youtube-subscriptions)
for source limits.

Existing subscription data needs no destructive migration. X/Bahamut cursors
remain unchanged; new YouTube subscriptions seed their current snapshot
without historical delivery. Existing single subscriptions preload their filters;
Save preserves tracking state. `/feed list` also offers filter editing. Drafts
are private, expire after 10 minutes, and are discarded on Cancel or restart;
no subscription change occurs before Save.
