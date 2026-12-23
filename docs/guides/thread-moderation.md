English | [繁體中文](../zh-TW/guides/thread-moderation.md)

# Thread moderation

Tomori and Nijika can ban members from a single thread or forum post. Bans belong
to one bot and one thread and persist across restarts.

## Banning and allowing

The thread's creator, an approved delegated manager or a bot admin can run, inside
the thread:

```text
/thread ban user:@Alice
/thread ban user:@Alice duration:1h30m
/thread allow user:@Alice
/thread list
```

- Without `user`, `ban` and `allow` open a form to pick up to 20 members; the ban
  form also takes the ban length. An invalid target rejects the whole batch. Replies
  are private and ping nobody.
- Owners, delegated managers, bot admins and bots cannot be banned. Discord's
  Administrator permission alone does not grant these commands.
- A ban deletes the member's new messages in the thread, refuses their commands and
  buttons, and keeps automatic replies and link previews from reacting to them.
  Existing messages stay; allowing a member does not restore deleted messages.
- `/thread ban` is permanent until `/thread allow` unless `duration` is given: one
  second to 365 days, as a number with a unit (`s`, `m`, `h`, `d` or `w`) or several
  such as `1h30m`. A timed ban ends silently.
- Banning a member again replaces their current ban, so a timed ban can shorten,
  extend or take the place of a permanent one.
- `/thread list` shows current bans, 20 per page, with when each timed ban ends.

## Vote bans

Any member can ask the thread to decide:

```text
/thread voteban user:@Alice
/thread voteban user:@Alice duration:1h30m
```

- `duration` sets the ban length in the same format, from one second to seven days.
  Otherwise the server's
  [thread vote ban length](settings.md#thread-votes-and-thread-management) applies.
- The initiator must be able to view the thread and not be banned. The target cannot
  be the owner, a delegated manager, a bot admin, a bot, already banned or gone.
- One open vote per target and per initiator; after a failed vote, no new vote
  against that member for 30 minutes.
- The card shows the threshold and how it was derived, with **Yes**, **No** and
  **Cancel vote**. Each member has one vote and can switch or withdraw it. The
  owner, delegated managers, bot admins and the initiator can cancel.
- A vote passes with at least the threshold of valid yes votes and more yes than
  no. Voters who left, lost the voter role or were banned no longer count.
- A pass bans the target for the ban length; the ban ends silently. `/thread allow`
  lifts it early, and a permanent ban replaces it.

The dynamic threshold is `max(2, ⌈active × share⌉)`, where active counts distinct
human authors in the thread over the last 7 days (at most 1000 messages read).
Votes survive restarts and wait out Discord errors as
[moderation votes](settings.md#moderation-votes) do.

## Replies from other bots

Nijika also deletes public messages from any bot, including other apps, when they
answer a currently banned member in the same thread: a command or button the
member triggered, or a reply to the member's message. Origins are never guessed
from mentions, names or timing, and replies without a reliable origin stay. Private
(ephemeral) replies from other apps cannot be removed.

## Delegated management

A replacement account can ask to manage a thread from any channel it can see:

```text
/thread claim thread:<thread> reason:<explanation>
```

Approval makes the applicant a manager of that thread only and clears their ban
there. It does not change Discord's thread owner or prove the two accounts belong
to one person. One pending request per applicant and thread; requests expire after
seven days.

### Claim reviewers

- **Default:** the server's managers, meaning the owner and members with
  **Manage Server**.
- **Configured:** on Tomori and Nijika, managers can list up to 25 members and 25
  roles as [claim reviewers](settings.md#thread-votes-and-thread-management); a
  non-empty list replaces the managers.

Each reviewer gets a DM card with the thread, reason and **Approve** / **Reject**,
at most 25 people. If nobody or more than 25 people would qualify, the claim is
refused and the applicant is told why.

Only someone who is a reviewer at the moment of pressing can decide, and only on a
card sent to them; bot admins decide only when they are reviewers. The first
decision wins. The applicant gets a DM with the result; if an approval DM fails,
the bot mentions them in the thread instead.

### Direct grants

Bot admins can manage delegates directly:

```text
/thread manager add thread:<thread> user:@Replacement
/thread manager remove thread:<thread> user:@Replacement
/thread manager list [thread:<thread>]
```

Owners and delegates cannot delegate further. Removing a delegate also rejects
their pending requests. The list is private and paged in place.

## Setup and limits

- Enable `thread_moderation` and the `thread` command in the bot's `config.json`
  (the examples do) and set `MONGO_URI`; then register commands.
- The bot needs **View Channel**, **Manage Messages** and **Read Message History**
  in the thread, plus **Send Messages in Threads** for vote cards. A ban checks these
  before saving; `/thread allow` works even when deletion permission is lost.
- `/thread voteban` also needs the server's `thread_vote` switch, which starts on.
- Discord still accepts a banned member's message; the bot deletes it afterwards,
  so it may appear briefly or notify. Messages sent while the bot is offline are not
  removed later.
- If the database is unavailable, ordinary members' thread events are ignored
  without deleting anything, and commands answer that moderation is unavailable.
