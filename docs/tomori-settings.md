# Tomori and Nijika server settings

Tomori and Nijika's `/settings` opens a private Discord panel for the current server. Saved
changes take effect without restarting and do not affect another server or bot.
The command is automatically included in both bots' runtime and registration CLI;
it cannot be disabled through the panel and is unavailable on other personalities.
Register commands with `npm run register -t <bot>` before using the new entry.

## Access

Server owners and members with **Manage Server** always have access and recovery
authority. Managers choose an editing audience and delegated categories:

| Audience       | Additional editors                       |
| -------------- | ---------------------------------------- |
| Managers       | None; initial default                    |
| Selected roles | Members holding any selected server role |
| Everyone       | All current server members               |

Everyone edits shared server preferences, not personal settings. Panel grants do
not assign Discord roles or grant Discord permissions. Discord integration-level
command restrictions still apply; repair those in Server Settings > Integrations
if `/settings` is hidden.

Managers alone change access rules, destination channels, moderation, logging,
preview message deletion and preview-count ceilings. Delegation covers automatic
replies, social-preview preferences, and activity/giveaway/temporary-role/
entertainment/report feature switches and scopes. Actual feature use retains its
existing Discord, creator and operator authority checks. Entertainment has a master feature switch plus individual command switches and
per-member cooldowns. General language/time-zone, moderation-vote parameters,
announcement publisher roles and thread claim reviewers remain manager-only.

Every save rechecks current membership, roles and grants, so role removal or
category revocation takes effect on the next submission. Deleted editor roles
never open access to everyone; the panel lists them as needing attention so
managers can repair them. Access has its own form and is always saved apart from
preference changes.

## Panel layout

The panel is one private Components V2 message that changes in place. Four tabs
list at most six rows each; a tab with nothing the editor may change is hidden,
as is any feature the deployment does not offer.

| Tab        | Rows                                                                                                |
| ---------- | --------------------------------------------------------------------------------------------------- |
| Chat       | Automatic replies, social previews, `/talk`, entertainment                                          |
| Moderation | Event mirroring, command logs, moderation votes, thread management, thread votes, announcements     |
| Activities | Activities, giveaways, roll calls, temporary roles, role panels, reports                            |
| Server     | Earthquake notifications (Tomori), editing access, language and time zone, output channels, history |

Each row shows 🟢 on, ⚪ off or 🟡 needs attention, and one line of key
parameters. A **needs attention** list above the tabs collects every row that
cannot work as configured, each with a button that opens its fix: an enabled
event mirror or command log without a usable channel, an earthquake feed whose
channel is gone or lacks bot permissions, an unusable default giveaway channel
while giveaways are on, automatic replies with no reply type, social previews
with no available platform, votes whose voter roles were all deleted,
announcements whose publisher roles were all deleted, thread management that is
on while every configured claim reviewer is gone, and role-based access whose
editor roles were all deleted. The thread management fix opens the claim reviewer
form directly. Destination checks read the bot's cached
permissions (View Channel, Send Messages, Embed Links).

| Row kind                          | **Settings** opens                                           | Forms                                                                                                                                 |
| --------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| Simple feature                    | One form: switch, scope mode, selected and excluded channels | Event mirroring and command logs add their output channel to the same form                                                            |
| Automatic replies                 | A feature page                                               | Switch and channels; reply types; random percentage and cooldown                                                                      |
| Social previews                   | A feature page                                               | Switch and channels; platforms; video, original-embed strategy and (managers) preview count                                           |
| Entertainment                     | A feature page                                               | Switch and channels; enabled commands; slash-command cooldowns; context-menu cooldowns                                                |
| Moderation votes                  | A feature page; managers only                                | Switch and channels; threshold mode and values; window and default timeout; voter roles                                               |
| Thread votes                      | A feature page; managers only                                | Switch and channels; threshold mode and values; window and ban length; voter roles                                                    |
| Thread management                 | A feature page; managers only                                | Switch and channels; claim reviewers (members and roles)                                                                              |
| Announcements                     | A feature page; managers only                                | Switch and channels; publisher roles                                                                                                  |
| Earthquake                        | A feature page; Tomori managers only                         | Warning and report switches with the shared channel; optional warning role                                                            |
| Access, language, output channels | One form; managers only                                      | Audience, editor roles and delegated categories; language and IANA time zone; command-log, event-mirror and default giveaway channels |
| History                           | A read-only list paged in place                              | Recent revisions with editor, time and changed fields, filtered by editing authority                                                  |

A feature page has one section per parameter group, each with **Edit** for a
form holding only that group, and **← Back** to the tab. A disabled simple
feature shows **Turn on** instead of **Settings**, which enables it in place;
when its output channel is missing it shows **Settings** so the channel can be
chosen first. `/settings feature:<name>` jumps straight to a row: a simple row
opens its form at once, a page row opens the page, and an unavailable name opens
the panel with a notice. Suggestions list only rows the member may change.

Reply types and platforms allow an empty selection to disable all entries.
The nhentai, wnacg and E-Hentai providers act only in age-restricted channels.
All three start selected on every server, including those saved before they
existed. See
[gallery readers](configuration.md#gallery-readers).
The preview-count field shows the actual deployment-constrained range: integer
`1` through `min(5, social_link_preview.maxUrlsPerMessage)`. This counts successful
URL previews from one message, rather than restricting posted links. Optional
modal multi-choices explicitly use `required: false` with `min_values: 0`, as required
by the [Discord component contract](https://docs.discord.com/developers/components/reference#string-select-string-select-structure).
A form has at most five fields.

## Saving and undo

Each form saves when submitted; there is no draft. The panel then shows a saved
notice with every changed field as before → after and an **Undo** button, and
marks the edited group on a feature page. **Undo** restores the previous values
of exactly those fields through the same checks as a save.

A form is based on the settings at the moment it opened. A save in between by
someone else is merged when it touched other fields; when it touched the same
fields, nothing is saved and a notice offers **Fill in again**, which reopens the
form with the submitted values on top of the latest settings. **Undo** likewise
refuses when those fields changed since. Invalid input, such as a number out of
range or an unknown time zone, saves nothing and shows which field, the accepted
range and what was typed, with **Fill in again**.

Navigation and opening a form answer from the in-memory snapshot, never waiting on
the database, so they stay within Discord's three-second window. A save
acknowledges first, then re-reads membership and settings. Each panel and modal
is bound to its editor and message; a modal submission consumes a one-use nonce
tied to its form. A panel expires after ten idle minutes and on restart. Save
failures never imply success; an uncertain database acknowledgement remains
pending until the stored operation can be reconciled.

Unapplied retries recheck the original editor's current membership, grants and
resource access. Revoked authority cancels the retry with a revision-only update
that fences the old operation; already committed writes are simply synchronized.

Channel exclusions inherit through categories and parent channels/threads and
win over selected-channel inclusion. Static permission-rank restrictions still
apply. Selected resources must belong to this server and be visible to the
editor; destinations require the bot's View Channel, Send Messages and Embed
Links permissions. Missing/deleted destinations stop that output. Native channel
selectors support text and announcement destinations; scope selectors also
support categories, forums, media/voice channels and threads.

Feature switches cover slash commands, context menus, relevant modals/buttons,
and automatic message events. Creating an activity, giveaway or temporary role
can be disabled while existing participation, closure, drawing, expiry and
cleanup continue. Thread disable preserves existing blocked-member enforcement
and unblock/rejection paths; it prevents new claims, bans, manager grants and
approval of pending claims. Thread vote disable prevents new votes; running
votes still accept ballots and are judged, but a pass is not enforced. Announcement
disable prevents new posts in the scoped channels, including scheduled posts that
come due there; managing, editing and deleting existing posts continues. Reports disabled also block leaderboard pagination.
Signed `/talk` and configured giveaway creation must pass the actual destination
scope as well as the invoking channel scope.

Automatic-reply cooldowns are per server/channel, reserved before the first
matching send, and protect concurrent events. Unmatched messages consume no
cooldown; attempted sends that fail still consume one. State resets on restart.
Targeted member replies are retired; stored `autoReply.lucky` preferences are
removed when read. Random replies still use the server's stored `[*]` entries.

Social providers and preview counts cannot exceed deployment capabilities.
Disabling videos skips download/attachment work while preserving static preview
cards and source links. Members may switch between keeping and suppressing the
original embed; transitions involving original-message deletion require a manager.

## General preferences

Managers choose the public response language (`en`, `zh-TW`, or deployment
inheritance) and an IANA time zone such as `Asia/Taipei`, `America/New_York` or
`UTC`. A blank time-zone input inherits deployment configuration; unsupported
zones are rejected. Guild report calendars and activity date interpretation use
this effective zone. Inheritance is the default for existing and new records.

Interactions, guild events and scheduled jobs resolve their source guild through
an asynchronous context; concurrent guilds never mutate a shared locale or zone.
Scheduled callbacks resolve saved preferences again at execution. Private
`/settings` pages and forms still follow the editor's Discord locale. Generic DMs
without a source guild inherit deployment preferences.

## Entertainment preferences

The entertainment master feature and scope must allow a command before its
individual switch is considered. Separate controls cover `/gay`, `/give_score`, and
the author-avatar, avatar, sticker and score context menu commands. Cooldowns are integer seconds from `0` to `86400`, per guild,
member and command; `0` disables the cooldown. Every command starts enabled with
no cooldown. A reservation precedes dispatch and failed attempts consume it.
State is bounded in memory, isolated per application and reset on restart.
Changing the cooldown does not clear an existing reservation. Editors delegated
the entertainment category may adjust these preferences. Stored `random_restaurant`
preferences from the retired command are ignored on read and dropped at the next
save, with no schema version change.

## Moderation-vote preferences

Only managers may configure:

| Preference      | Accepted values                                          | Default                          |
| --------------- | -------------------------------------------------------- | -------------------------------- |
| Threshold mode  | Fixed or dynamic                                         | Fixed                            |
| Required votes  | Integer 2-50; used in fixed mode                         | 5                                |
| Active share    | Integer 1-100%; used in dynamic mode                     | 30%                              |
| Voting window   | Integer 10-600 seconds                                   | 60                               |
| Default timeout | Integer 1-5 minutes                                      | 1                                |
| Voter roles     | Up to 25 current server roles; any listed role qualifies | Empty: all current human members |

Dynamic mode requires `max(2, ⌈active × share⌉)` votes, with no upper bound.
`active` is the number of distinct human authors in the vote channel during the
last 24 hours, excluding bots, webhooks and the target. The bot reads at most
1000 recent messages (10 requests) through the Discord API, not the message
archive; at that limit the poll shows "at least N". It needs **Read Message
History** in the channel. If the read fails, no poll starts and the member is
asked to retry; the threshold is never guessed.

An explicit `/ban_user duration` overrides the default within the existing
1-5 minute command bounds. Configured roles are the only allowed role mentions;
empty eligibility pings nobody. Neither bot uses the legacy `roles.ban_user`
ping mapping for these new controls.

The poll is a Components V2 card showing the target, initiator, timeout,
deadline, threshold (for a dynamic one, the active count and share it came
from), the voter roles and the live yes/no count, with **Yes**, **No** and
**Cancel vote** buttons inside it. When voter roles are set, a plain-text line
mentioning them comes first: it is the only message that pings and the text a
mobile push shows, and the card itself pings nobody. If the card cannot be
posted, the line is deleted and no poll starts.

- **Ballots.** Each eligible member has one vote and can switch; pressing the
  same button again withdraws it. The target, bots and members without a voter
  role cannot vote. The initiator gets no automatic vote. A ballot is confirmed
  privately at once; the card's count follows within about 3 seconds
  ([live cards](architecture.md#live-cards)).
- **Pass rule.** A poll passes with **at least n valid yes votes and more yes
  than no**; a tie fails. The yes count is compared with the threshold as the
  👍 count was, and the no votes can only stop a punishment, never cause one.
- **Judgement.** Each ballot is rechecked: voters who left or lost every voter
  role no longer count, and voter roles stay those frozen at the start. Failed
  reads do not authorize punishment. The result, the valid counts and the
  reason a pass was not enforced replace the rule on the same card and the
  buttons are disabled; a deleted card gets a new one without buttons.
- **Cancel.** The initiator and configured bot admins can cancel an open poll;
  the card names who cancelled.

Existing polls retain their starting parameters; disabling the feature or
changing its voter-role policy cancels pending punishment.

- **Punishment.** A passed poll times the target out when the bot may (Moderate
  Members and a role above the target). When it may not, as for server admins
  and the owner, or when Discord refuses the timeout, the bot instead deletes
  every new message the target sends anywhere in the server for the same
  duration and keeps auto-replies and plugins from reacting to them (Manage
  Messages at server level; a channel that denies it keeps the message and
  logs the failure). Either way the bot answers the target's commands,
  buttons, menus and forms privately with a restriction notice until the
  punishment ends. The card says which punishment applied and until when.
- **Who cannot be voted on.** Bots and the bot's configured admins, at start
  and at enforcement. A poll is also refused when the bot can neither time the
  target out nor delete messages, and a passed one is cancelled with no
  punishment when the target left or became untouchable meanwhile.

Tomori and Nijika persist each poll, its frozen parameters and its ballots in
the guild's [`moderation_votes`](architecture.md#persistence-and-external-services)
collection. After a restart, open polls are rescheduled. A poll whose deadline
passed while the bot was offline is judged at once if it ended at most five
minutes earlier; otherwise it is cancelled on its card with no timeout, because
a late one-to-five-minute timeout serves no purpose. Polls started before the
buttons existed are still judged from their 👍 reactions (see
[upgrade notes](upgrading.md#ban_user-button-votes)).
The punishment is stored on the poll's record, so a restart keeps it enforced
until it ends. Personalities without server settings keep their 👍 poll, its
plain-text call and the same punishment in memory only.

## Thread vote preferences

[`/thread voteban`](thread-moderation.md#vote-bans) has its own `thread_vote`
feature switch, separate from `thread_management`, so a server can turn off only
the votes. It starts on for every server, including servers saved before it
existed. Only managers may configure:

| Preference     | Accepted values                                          | Default                          |
| -------------- | -------------------------------------------------------- | -------------------------------- |
| Threshold mode | Fixed or dynamic                                         | Dynamic                          |
| Required votes | Integer 2-50; used in fixed mode                         | 5                                |
| Active share   | Integer 1-100%; used in dynamic mode                     | 30%                              |
| Voting window  | Integer 1-1440 minutes (24 hours)                        | 10                               |
| Ban length     | Integer 1-168 hours (one week); `hours` overrides it     | 24                               |
| Voter roles    | Up to 25 current server roles; any listed role qualifies | Empty: all current human members |

A vote keeps the settings it started with; later changes do not affect it.

## Thread management preferences

The **Thread management** page of the Moderation tab has two manager-only forms:
**Switch and channels** for the `thread_management` feature, and **Claim
reviewers**, which holds up to 25 members and up to 25 roles who receive
[`/thread claim`](thread-moderation.md#claim-reviewers) review cards and may
approve or reject them. Both lists start empty for every server, including
servers saved before they existed; while they are empty, the server's managers
(the owner and members with Manage Server) review, and the summary says so. A
non-empty list replaces the managers. The row needs attention while the feature
is on and every listed member left the server and every listed role was deleted,
because claims are then refused. Listed members must be current human members
when saved; the panel judges departures from the bot's member cache, refreshed
for listed members whenever `/settings` opens. The row summary shows the channel
scope and the reviewers.

## Announcement preferences

The `announcements` feature switch starts on for every server, including servers
saved before it existed. Managers set it on the **Announcements** page of the
Moderation tab: **Switch and channels** controls where new posts may go, and
**Publisher roles** holds up to 25 roles whose members may publish, schedule, edit
and delete [announcements](announcements.md). Members with Manage Server and the
bot's `admin` IDs can always publish; an empty list leaves only them. The row
summary shows the channel scope and the publisher roles, and the row needs
attention when every configured publisher role was deleted. Both forms are
manager-only; announcements cannot be delegated.

## Defaults, migration and recovery

At first startup, persist a fixed inventory of already joined servers. These
servers receive a one-time seed of their current feature behavior and static
channel maps. Later joins receive safe defaults: interactive features are
available, while automatic
replies, social previews, event mirroring, command logs and moderation votes
start off. Destinations are unset and editing is manager-only. New automatic
reply preferences start at 0.5% with a five-second cooldown, subject to operator
bounds.

Initialization copies supported preferences into MongoDB; it never edits or
removes `config.json`. Existing persisted records always win over the legacy
seed, including after a restart:

| Setting source                                                               | Authority after initialization                                                |
| ---------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `guilds.<guildId>.channels.debug`, `.event`, `.giveaway`                     | Seeded once; edit subsequent destinations in `/settings`                      |
| Feature switches/scopes, editor grants and panel parameters                  | Per-server database record; defaults and supported legacy values seed it once |
| `guilds.<guildId>.roles`, permission ranks and other unexposed configuration | Still read from deployment configuration; not copied into panel settings      |
| Secrets, provider endpoints, installed commands and operator ceilings        | Still deployment-controlled; the panel cannot override them                   |

Configuration changes after seeding do not overwrite saved server preferences.
The exceptions are schema upgrades, which keep each record's revision and
history: version 3 adds the nhentai and wnacg providers once to every record
saved under an earlier version (later removals stay), version 5 gives
existing moderation-vote preferences the fixed threshold mode and a 30% active
share, so current behavior is unchanged, version 6 turns the `thread_vote`
switch on with default thread vote preferences, version 7 adds the 24-hour
thread vote ban length to records that lack it, version 8 turns the
`announcements` switch on with an empty publisher role list, version 9 adds
empty thread claim reviewer lists, and version 10 adds the E-Hentai provider
once (later removals stay).
Operator capability changes still restrict effective behavior. A missing
database/settings snapshot stops policy-dependent outputs rather than reverting
to permissive defaults. Failed loads and pending writes retry using
`MONGO_RECOVERY_INTERVAL_MS`; unaffected servers continue operating.

Settings are stored in each server's database with an application-ID key. The
fixed migration inventory uses the application ID as a reserved control database
suffix under the same Mongo URI prefix. Include that database in backups and
grant the deployment account access. It contains configuration metadata, not
messages. Version-1 documents upgrade to version 2 on read with a schema/version/revision
compare-and-swap. Missing sections receive compatibility defaults; existing
preferences, revision and history are retained. A concurrent user save wins over
a stale upgrade. Unknown versions fail closed. The repository maintains a unique
application/server index, schema version, revision and the latest 50 atomic audit entries (actor/time/field names).
No custom reply text, interaction tokens or message content enters this history.

Leaving a server clears runtime snapshots and panels but retains persisted
settings for rejoin. Rejoining reloads settings and revalidates resources before
use. One process per application is supported; concurrent replicas need
separate cache-invalidation work.

## Output versus storage

Disabling event mirroring or command-log output does **not** stop host audit logs,
attachment caching/archiving or message-archive collection. The panel reports
this distinction and never deletes historical data. Operator-only settings
remain in deployment configuration: secrets, external endpoints/proxies, global
identity, bug-report hub, storage retention and hard resource limits. Neither bot
composes AI chat; this panel cannot enable it. Both bots' social-feed subscriptions
remain managed by `/feed`. Nijika's earthquake destinations/roles and level-role
sync remain deployment-controlled; Tomori earthquake delivery uses the panel.
Social-feed and earthquake background posts use deployment language rather than
the panel's per-server language preference.

## Earthquake notifications

Tomori managers open **Earthquake notifications** on the Server tab. One form holds
the separate early-warning and CWA-report switches with the shared
text/announcement channel; another holds the optional role. A switch for a source
the operator has not configured is only offered while it is still on, so it can
be turned off. Both switches default off
for existing and new servers. Enabling either feed requires a destination; clearing
the role is valid and preserves delivery without mentions. Only warnings reaching
the deployment intensity threshold mention the selected role. CWA reports never
mention anyone.

Unavailable sources cannot be enabled: the operator must configure Tomori's
`EARTHQUAKE_ALERT_PORT`/`EARTHQUAKE_ALERT_KEY` and caller/proxy route for warnings,
and `CWA_API_KEY` for reports. Each bot process needs a separate unused alert port.
Settings are server-scoped and manager-only, including when other categories are
delegated. Source capability removal suppresses delivery without discarding saved
preferences. Missing settings or invalid destination permissions stop delivery;
there is no fallback to deployment channel maps. Updates recheck current settings,
so disabling a feed or changing its channel/role affects subsequent deliveries.
Nijika retains its deployment-controlled earthquake routing.

Version 4 adds the disabled earthquake section and removes the retired targeted
reply flag without changing existing settings revisions or audit history.

## Planned extensions

Tracked next-stage work for this feature:

- Optional setup wizard and activity/giveaway/temporary-role defaults.
- Narrower feature-use role policies.
- Dynamic privacy-rank editing and true per-guild collection/retention controls.
- Cross-process snapshot invalidation before supporting multiple replicas.

These controls are not shown as functional editors in the current panel.
