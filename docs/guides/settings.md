English | [繁體中文](../zh-TW/guides/settings.md)

# Server settings

Tomori and Nijika's `/settings` opens a private panel for the current server. Saved
changes take effect at once, without a restart, and affect only this server and
this bot. Both bots always register `/settings`; other bots do not have it.

## Who can edit

The server owner and members with **Manage Server** are managers: they can always
edit everything and recover access. Managers may let more people edit some
categories:

| Audience       | Additional editors                       |
| -------------- | ---------------------------------------- |
| Managers       | None (default)                           |
| Selected roles | Members holding any selected server role |
| Everyone       | All current server members               |

Delegated editors may change automatic replies, social previews and the switches
and channel scopes of activities, giveaways, temporary roles, entertainment and
reports. Access rules, output channels, moderation, logging, language and time
zone, moderation votes, announcement publishers, thread claim reviewers, earthquake
notifications, personas and profile rotation stay manager-only. Panel access never grants Discord
roles or permissions, and using a feature still needs its own permissions.

Every save rechecks the editor's current membership and roles. If all editor roles
are deleted, the panel asks managers to repair access; it never opens editing to
everyone.

## Panel layout

The panel is one private message with four tabs. Rows the editor cannot change
and features this deployment does not offer are hidden.

| Tab              | Rows                                                                                                                |
| ---------------- | ------------------------------------------------------------------------------------------------------------------- |
| Chat             | Automatic replies, social previews, `/talk`, entertainment, personas                                                |
| Moderation       | Event mirroring, command logs, moderation votes, thread management, thread votes, announcements                     |
| Activities & fun | Activities, giveaways, roll calls, temporary roles, role panels, reports                                            |
| Server           | Earthquake notifications, profile rotation, editing access, language and time zone, output channels, change history |

Each row shows a green check (on), a gray dash (off) or a yellow ! (needs
attention) with a one-line summary. The **needs attention** list above the tabs
collects every row that cannot work as configured, such as an enabled log without a usable channel or votes whose voter
roles were all deleted, each with a button that opens its fix.

**Settings** on a row opens its form, or a page with one **Edit** button per
group of options. A disabled simple feature shows **Turn on** instead.
`/settings feature:<name>` jumps straight to one row. **Change history** lists
recent changes with editor, time and changed fields.

## Saving and undo

- Each form saves when submitted. The notice lists every changed field as
  before → after with an **Undo** button that restores exactly those fields.
- If someone else changed the same fields after your form opened, nothing is saved
  and **Fill in again** reopens the form with your values on the latest settings.
  Changes to other fields are merged.
- Invalid input saves nothing and names the field, the accepted range and what was
  typed.
- A panel expires after ten idle minutes or a bot restart; run `/settings` again.

## Channels and scopes

Each feature has a scope: all channels, selected channels, or all except excluded
ones. Exclusions inherit through categories and parent channels and win over
selections. Output channels must belong to this server and allow the bot to view,
send messages and embed links; a deleted destination stops that output.

Turning a feature off stops new use but lets existing items finish: running
giveaways can still be drawn, temporary roles still expire, and votes already
running are still judged. Turning off event mirroring or command logs does not stop
host logs, attachment storage or the message archive.

## Language and time zone

Managers choose the public reply language (`en`, `zh-TW`, or the deployment
default) and an IANA time zone such as `Asia/Taipei`; blank inherits the
deployment. Reports, activity dates and scheduled posts use this zone. The panel
itself follows each editor's Discord language.

## Entertainment

A master switch and scope cover `/fun gay`, `/fun score`, `/change_avatar` and the
avatar, sticker and score context menus; each also has its own switch and a per-member cooldown of 0 to
86400 seconds (0 means none). Cooldowns reset when the bot restarts.

## Moderation votes

`/vote timeout` starts a public vote card with **Yes**, **No** and **Cancel vote**.

| Preference      | Accepted values                   | Default                   |
| --------------- | --------------------------------- | ------------------------- |
| Threshold mode  | Fixed or dynamic                  | Fixed                     |
| Required votes  | 2–50, fixed mode                  | 5                         |
| Active share    | 1–100%, dynamic mode              | 30%                       |
| Voting window   | 10–600 seconds                    | 60                        |
| Default timeout | 1–5 minutes                       | 1                         |
| Voter roles     | Up to 25 roles; any one qualifies | Empty: every human member |

- **Dynamic threshold.** `max(2, ⌈active × share⌉)`, where active counts distinct
  human authors in the channel in the last 24 hours (the bot reads at most 1000
  messages and needs Read Message History).
- **Voting.** Each eligible member has one vote, can switch, and withdraws it by
  pressing the same button. The card's count updates within a few seconds. Only
  the voter roles are pinged, in a line above the card.
- **Passing.** At least the threshold of valid yes votes and more yes than no; a
  tie fails. Voters who left or lost their voter role no longer count.
- **Punishment.** The target is timed out. If a timeout cannot reach them (server
  admins, the owner, or Discord refuses), the bot deletes their new messages in the
  server for the same duration instead, which needs Manage Messages. Either way
  their interactions with the bot are refused until it ends.
- **Exempt.** Bots and the bot's configured admins cannot be voted on. The initiator
  and bot admins can cancel a vote.

Votes and punishments survive restarts. A `/vote timeout` vote is judged only within
five minutes of its end; a later one, such as a vote that ended while the bot was
offline, is cancelled.

If Discord cannot return a vote's guild or channel when the vote ends, the vote stays
open and is judged once Discord answers: the bot retries every minute and cancels the
vote 24 hours after its deadline. A deleted channel or guild cancels the vote. Thread
votes are settled the same way.

## Thread votes and thread management

[`/thread voteban`](thread-moderation.md#vote-bans) has its own `thread_vote`
switch, on by default, separate from thread management.

| Preference     | Accepted values                    | Default                   |
| -------------- | ---------------------------------- | ------------------------- |
| Threshold mode | Fixed or dynamic                   | Dynamic                   |
| Required votes | 2–50, fixed mode                   | 5                         |
| Active share   | 1–100%, dynamic mode               | 30%                       |
| Voting window  | 1–1440 minutes                     | 10                        |
| Ban length     | `1s`–`7d`, such as `2h` or `1h30m` | `1d`                      |
| Voter roles    | Up to 25 roles; any one qualifies  | Empty: every human member |

A vote keeps the settings it started with. The **Thread management** page also
holds **Claim reviewers**: up to 25 members and 25 roles who review
[`/thread claim`](thread-moderation.md#claim-reviewers) requests. While both lists
are empty the server's managers review; a non-empty list replaces them.

## Announcements

The `announcements` switch (on by default) controls where new
[announcements](announcements.md) may be posted. **Publisher roles** lists up to 25
roles whose members may publish and manage posts; members with Manage Server and
the bot's admins always can. Turning the switch off still lets staff edit and
delete existing posts.

## Earthquake notifications

One form holds the early-warning and CWA-report switches with a shared text or
announcement channel; another holds an optional role. Both feeds start off. Only
warnings at or above the deployment's intensity threshold mention the role; CWA
reports never mention anyone. A feed the operator has not configured cannot be
turned on.

## Personas

On bots that offer `/change_avatar`, managers set up the personas members switch the bot
to. A persona has a name (also the bot's nickname, up to 32 characters), an optional
colour role and an avatar uploaded in the form: PNG, JPEG, GIF or WebP up to 8 MiB,
checked by its content. A server holds up to 25. A switch changes the bot's avatar,
nickname and colour role in this server only. The entertainment switch decides who may
switch; a server cooldown (default and minimum 10 minutes) spaces switches out because
Discord limits profile changes. The bot needs Manage Roles and a role above the colour
roles. Images are kept in the data directory; a removed one is deleted after a day.

## Server profile rotation

Off by default. Managers upload profiles (a server name of 2 to 100 characters and an
icon, with the same image rules as personas) and choose an interval of 10 minutes or
more and an optional date range in the server's time zone. While it is on and today is
in the range, the bot changes the server's name and icon to a random profile at a random
time within the interval, never the same one twice in a row. Turning it on keeps the
current name and icon; turning it off, removing the last profile or leaving the range
restores them. It needs the bot's Manage Server, which the row reports when missing. A
failed change waits 10 minutes, doubling up to 6 hours. Let only one bot rotate a server.

## New servers and stored data

A server without saved settings starts with automatic replies, social previews,
event mirroring, command logs and moderation votes off, no output channels and
manager-only editing. `config.json` never overwrites saved preferences, but
deployment limits still apply.

Settings live in each server's database; include it in backups. Leaving a server
keeps its settings for a later rejoin.
