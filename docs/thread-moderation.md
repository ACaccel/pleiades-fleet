# Thread moderation

Tomori and Nijika can enable persistent, bot-scoped moderation in threads,
including forum posts. In the current thread, its creator (`ownerId`), an approved delegated
manager, or a user listed in Nijika's `config.admin` can run:

```text
/thread ban users:@Alice @Bob
/thread allow users:@Alice @Bob
/thread list
```

`users` accepts user mentions or Discord user IDs separated by whitespace or
commas, with at most 20 unique users per invocation. Roles and everyone mentions
are not accepted. Input and authority are checked before the single atomic write;
an invalid target rejects the entire batch. Ban targets must still be guild
members; allow also works after a member leaves. Owners, delegated managers, configured admins and
bots cannot be banned. Discord's Administrator permission alone does not grant
access to these commands. Responses are private and do not ping targets.

`/thread list` shows the current bot's bans in force for this thread, including
members who have left the guild. It uses the same owner/admin/delegate
authorization and does not require message-deletion permissions. Results include
user mentions and IDs, ordered by ID, with 20 users per page; a [vote
ban](#vote-bans) also shows when it ends, as an absolute and a relative Discord
timestamp. Use **Previous**, **Next** and **Refresh** on the private message;
the slash command no longer takes `page`. Only the original requester can
operate that message. Each click rechecks current authority and reads current
state; shrinking lists clamp to a valid page, while revoked authority removes
the controls.

A ban combines three restrictions: delete subsequent messages, reject commands
and components, and suppress bot triggers such as automatic replies and link
previews. Autocomplete returns no suggestions. The restriction list belongs to
this bot and this thread. Bans from `/thread ban` are permanent: they persist
across restarts until explicitly allowed. Vote bans end on their own;
`/thread allow` lifts either kind, and a permanent ban replaces a running vote ban.
Existing messages are not purged; allowing a user does not restore deleted
messages. Edits from blocked users do not trigger this bot's message-update
subscribers, but do not delete older messages.

## Vote bans

Any member can ask the thread to decide on a ban:

```text
/thread voteban user:@Alice
/thread voteban user:@Alice hours:6
```

`hours` (1–168) sets this vote's ban length; without it the vote uses the
server's [thread vote ban length](tomori-settings.md#thread-vote-preferences)
(24 hours unless changed).

The command works only inside a thread and targets one member. The initiator
must be a human member who can view the thread, is not banned there and is not
the target; no owner or delegate authority is needed. The target cannot be the
owner, a delegated manager, a configured admin, a bot, an already banned member
or someone who left the server. The bot needs **View Channel**, **Send Messages
in Threads**, **Manage Messages** and **Read Message History** in the thread.

Abuse limits, per bot and thread:

- One undecided vote per target and one per initiator.
- After a vote against a member fails, no new vote against them for 30 minutes.

The bot posts a public Components V2 card with the target, initiator, deadline,
ban length, threshold and how it was derived, and the current yes/no counts, with
**Yes**, **No** and **Cancel vote** buttons inside it. Each member has one vote and can switch;
pressing the same button again withdraws it. The initiator gets no automatic
vote. The target, bots, members banned in the thread and members without a
configured voter role cannot vote. The thread owner, delegated managers,
configured admins and the initiator can cancel. Mentions on the card never ping.
A ballot is confirmed privately at once; the card's counts follow within about
3 seconds, as busy cards are [redrawn at most once per interval](architecture.md#live-cards).

A vote **passes with at least n valid votes and more yes than no**; a tie fails.
At the deadline each ballot is rechecked: voters who left the server, lost the
voter role or were banned in the thread no longer count. Before banning, the bot
rechecks that the target can still be banned, that the feature is still on and
that it still has the permissions above. A pass bans the target in this thread
for the vote's ban length, 1 to 168 hours (one week) from the judgement; the result
card shows when the ban ends. The ban has the same effect as `/thread ban` and
`/thread allow` lifts it early. It ends silently: no message is posted, and the
member's next message or interaction is simply accepted. A longer vote ban
already in force is kept, and a permanent ban stays permanent.

Vote bans applied before the ban length existed (server settings version 6) were
stored as permanent bans and cannot be told apart from `/thread ban`; they stay
until `/thread allow`. A vote that was already running when the ban length was
introduced bans for 24 hours.

The threshold n is fixed when the vote starts and shown on the card, for example
"active here in the last 7 days: 12 × 30% → 4 votes". It follows the server's
[thread vote settings](tomori-settings.md#thread-vote-preferences):

- Fixed: n is the configured value.
- Dynamic: n = max(2, ⌈active × share⌉), with no upper limit. `active` is the
  number of distinct human authors in the thread over the last 7 days, excluding
  bots, the target and banned members. The bot reads at most 1000 messages (10
  requests) through the Discord API, not the message archive; at that limit the
  card says "at least N". Discord's thread member count is not used: it stops at
  50 and includes members who never posted. If the read fails, no vote starts.

When a vote fails, is cancelled or is not enforced, the card shows the valid
counts and the reason, and its buttons are disabled. If the card was deleted,
the result is posted as a new card without buttons. A card posted as an embed
before the Components V2 layout switches to it on its next update (a ballot, a
cancellation or the result). Votes are stored with their ballots, so a
vote whose deadline passed during a restart is judged immediately afterwards.
The card has buttons, so the **Delete bot message** context menu lets only members
who can manage messages and bot admins remove it; it is judged either way.

## Public replies from other bots

Nijika also deletes public messages from any bot when their origin can be
attributed to a currently banned user in the same thread. This includes other
Pleiades personalities and external apps. Discord interaction metadata identifies
the command or component initiator and takes precedence over reply references.
Otherwise, an ordinary same-thread reply reference can identify the original
author, including through up to three linked replies or saved source records.
Mentions, display names and timing are never used to guess an origin.

Verified banned user messages and their attributable bot replies retain a
source-ID record for seven days, allowing delayed replies to be recognized after
the original message has been deleted. The record stores IDs and expiration,
not message content. Unknown, inaccessible or cross-channel sources are retained;
current ban status is checked again, so allowing a user restores access. Bot
message edits with a verified banned origin are also eligible for deletion.

Nijika cannot intercept another app's command execution or delete private
(ephemeral) responses it cannot see. Bots may execute commands or briefly display
responses before deletion. Responses without reliable origin information remain.

## Delegated management and DM review

A replacement account can request management from any accessible guild channel:

```text
/thread claim thread:<thread> reason:<explanation>
```

`thread` is optional here and in `/thread manager add` and `remove`: run inside
the thread to target it directly. `/thread manager list` defaults to the whole
server, including when run inside a thread; specify `thread` to filter it.

The applicant must still be a guild member and able to view the target thread;
private-thread membership is checked when required. Reasons accept 1–1000
characters. Existing owners, admins and delegates do not need to apply. This is
a reviewed grant, not proof that two accounts have the same owner, and does not
change Discord's `ownerId` or grant access to other threads.

### Claim reviewers

Claims are reviewed by the server's own staff, never by default by the bot's
`config.admin` users, who run the bot rather than the server:

- **Default:** the server's managers, the same people who always administer
  `/settings`: the owner and human members with **Manage Server** (Administrator
  includes it).
- **Configured:** on Tomori and Nijika, managers can list
  [claim reviewers](tomori-settings.md#thread-management-preferences) in
  `/settings`, up to 25 members and 25 roles. A non-empty list replaces the
  default; there is no fallback to managers while it is set.

A claim's review card goes to the owner and then other managers by user ID, or
to the listed members still in the server and then current members of the listed
roles (by role order, then user ID). Bots and the applicant are skipped and each
person gets one card, at most 25 in total. Both the default and listed roles
fetch the server's full member list once per claim. `/thread claim` answers
privately and records no request when nobody remains (asking the member to have a
server manager set claim reviewers in `/settings`) or when more than 25 people
would qualify, because some reviewers would never see the card: with the default
the server must first set claim reviewers or reviewer roles, and with a list it
must narrow it. A personality without server
settings always uses the default.

### Review cards

Each recipient receives a DM review card, a
Components V2 container with the thread link, reason, status, applicant, original
owner, expiry and request time, and **Approve / Reject** buttons inside it. No
separate review channel is needed. Cards delivered as embeds before this layout
switch to it when they are next edited. Cards start disabled until their
recipient/channel/message bindings are saved. At least one usable card must be
delivered before the bot reports successful submission. Total delivery failure
closes the request, leaves every sent card showing the failed status with its
buttons disabled, and lets the applicant retry after one minute.
Review cards follow the shared [presentation color rules](architecture.md#discord-presentation-colors):
pending is yellow, approved is green, rejected or expired is gray, and delivery
failure is red. The card's text and buttons also identify its state.
Delivery has a five-minute lease. If the process stops before recording completed
delivery, another request after five minutes closes the abandoned delivery and
starts a new one. A card briefly visible before delivery completion cannot be
approved yet; the reviewer can retry that button shortly afterward.

A request can be decided only from a card delivered to the person pressing it, and
only by someone who is a reviewer at that moment under the server's current
setting: a manager under the default, or a listed member still in the server or a
current holder of a listed role. Membership, roles and permissions are fetched
fresh on every press, so a reviewer who was removed from the list, lost the role
or Manage Server, or left the server can no longer decide, even from a card they
already received. Bot admins decide only as reviewers. Requests submitted before
server reviewers existed were sent to the bot admins; only those admins can
decide them, from the cards they received. Approval rechecks
applicant membership, thread access and original owner, then atomically records the decision, grants management and clears the
applicant's ban in this thread. The first decision wins; replay cannot grant
again. Other cards are disabled on a best-effort basis and remain inoperative
even if editing their display fails. The applicant receives a DM with the
decision and thread link. If an approval DM fails (for example, the applicant
blocks server DMs), the bot mentions the applicant in the thread instead, which
needs **Send Messages in Threads**; rejections are never posted publicly.
Notifications are best-effort and do not undo a saved decision. Delivered cards and grants survive restarts.

Pending requests expire after seven days. One pending request per applicant and
thread is allowed; submissions for that thread are at least one minute apart.

### Direct grants

An admin can manage delegates directly:

```text
/thread manager add thread:<thread> user:@Replacement
/thread manager remove thread:<thread> user:@Replacement
/thread manager list
/thread manager list page:2
/thread manager list thread:<thread>
/thread manager list thread:<thread> page:2
```

These commands are admin-only; owners and delegates cannot delegate further.
Removal works after the user leaves and rejects their outstanding requests, so
old review buttons cannot restore revoked rights. Original owner/admin authority
is unaffected. Grants clear existing thread bans, and delegates cannot be banned
until their delegated management is revoked. The manager list is a private
Components V2 panel with 20 assignments per page, scoped to this bot and server.
Its ◀ / ▶ buttons page the same message in place and re-read the assignments;
each press rechecks the `admin` list and that the presser opened the panel. The
optional `page` option only chooses the first page shown. The server-wide list
shows each configured thread/user pair, sorted by thread ID then user ID, and
excludes threads with no delegated managers. A user managing multiple threads
appears once per thread. Specifying `thread` lists only that thread's managers.
Grant/revoke and review actor/time are retained for auditing.

## Enable and operate

The Tomori and Nijika configuration examples enable the feature:

```json
{
  "thread_moderation": { "enabled": true },
  "commands": ["thread"]
}
```

Merge these commands into the existing list. The block defaults to disabled when
omitted; invalid values fail startup. Enabling it requires `MONGO_URI`. Other
personalities remain disabled unless explicitly configured. Setting `enabled`
to false suspends enforcement without deleting saved restrictions.

`/thread voteban` also needs the server's `thread_vote` switch, which starts on;
see [server settings](tomori-settings.md#thread-vote-preferences). It can be
turned off independently of `thread_management`.

Register the bot's commands and deploy its updated code following
[local setup](contributing/local-setup.md#registering-slash-commands) and
[LCM release](contributing/lcm-release.md). The bot needs access to the thread and
the **View Channel** and **Manage Messages** permissions. A ban command checks
these permissions before saving; allow remains available if deletion permission
has been lost.

Discord threads inherit channel permissions, so this feature deletes messages
after they arrive rather than preventing Discord from accepting them. Messages
may briefly appear or generate notifications. Offline bots cannot enforce bans,
and messages sent while offline are not swept on restart. See Discord's
[thread permissions](https://github.com/discord/discord-api-docs/blob/main/developers/topics/threads.mdx)
and [message deletion permissions](https://github.com/discord/discord-api-docs/blob/main/developers/resources/message.mdx).

If deletion fails, Nijika still suppresses bot triggers and logs the failure.
If the database is unavailable, thread events from ordinary users are suppressed
without deleting messages whose restriction could not be verified; interactions
receive an unavailable response. Owners and configured admins remain exempt.
Delegated authority requires a working database. Restore database access to
resume normal checks. Unverifiable bot replies are retained to avoid deleting
unrelated users' responses.

## Implementation contract

`ClientEventBridge` awaits `ThreadModeration` before message event fan-out and
interaction routing. A moderation plugin in the parallel
event dispatcher would race with replies and is insufficient. Rejected messages
also skip this bot's guild-event attachment cache and update mirrors. Other bot
processes keep their own event handling and restrictions.

The `ThreadModeration` model lives in each guild database and uses a unique
`bot_id/thread_id` index with `blocked_user_ids` (permanent bans),
`blocked_until` (a map from user ID to the epoch milliseconds a vote ban ends),
`manager_ids`, embedded claims and management audit entries. A user is banned
while listed in `blocked_user_ids` or while their `blocked_until` entry is later
than the current time; managers never are. Expiry is evaluated on read, with no
scheduler. Each ban or allow write first prunes ended entries, skipping the
prune when a concurrent vote extended one. A vote ban is one atomic `$max`
write, so it keeps a later end; granting management or allowing a user clears
both kinds. Only snowflake user IDs become `blocked_until` keys. A claim notice's
`admin_id` holds its card's recipient. New claims store `review_scope: 'server'`;
claims without it predate server reviewers and stay admin-reviewed. Review
decision and grant share one atomic conditional update, requiring no multi-document
transaction. Recipient-bound message checks, status and expiry are part of the
update predicate. Repository reads query current state without a process-local
cache, so separate processes using the same bot ID observe successful changes on
subsequent events. Multi-user updates use atomic set operations; allowing an
unknown thread does not create an empty document. Already-running handlers are
not cancelled by a later ban. Records are retained when threads are deleted.
`ThreadMessageSource` has a unique bot/thread/message index and a seven-day TTL;
lookups reject expired entries immediately, before MongoDB's asynchronous TTL
sweep. Other moderation records are not automatically deleted.
