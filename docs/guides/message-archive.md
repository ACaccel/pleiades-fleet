English | [繁體中文](../zh-TW/guides/message-archive.md)

# Message archive

`msg-archive` is the only bot that writes the message archive. It captures messages
live, runs resumable full backups and optional periodic scans, and is controlled
through `/archive` in each guild's debug channel. Any bot can read the archive for
[`/traffic`](#activity-reports) and [`/fun gay`](fun-readings.md).

## What is archived

`backup_server` in msg-archive's `config.json` selects the guilds. Every readable
text, announcement, voice and stage chat, thread and forum post is covered.

| Content             | Kept                                                                                              |
| ------------------- | ------------------------------------------------------------------------------------------------- |
| Messages            | Text, author, times, embeds, mentions, reply target, stickers, polls, forwards                    |
| Edits and deletions | Up to 50 previous versions and the deletion time; content stays after deletion                    |
| Attachments         | Name, type, size and location; files are never downloaded                                         |
| Reactions           | Counts and complete user lists per emoji, including Super Reactions                               |
| Bot messages        | Only when an `archive_policy` rule includes them; otherwise an interaction record without content |

Edits made while the bot was offline keep only the last version, and a message
deleted while it was offline stays without a deletion time. Archived attachment
links do not open; files of deleted messages cannot be recovered. Nijika's admins
can browse archived documents, including content, with `/db`.

## Setup and access

1. List the guilds in `backup_server`, add `archive` to `commands`, and map
   `guilds.<id>.channels.debug`; the bot needs View Channel, Send Messages and Embed
   Links there.
2. Add every operator to msg-archive's `admin` list. Server owners and Manage
   Server holders are not included automatically.
3. Register with `npm run register msg-archive` (it always exposes only `/archive`).
4. Run a full backup, then enable the periodic schedule.

Every command and button checks the `admin` list, the guild, the debug channel and
that the bot is msg-archive. Anyone else gets a private refusal and the shared panel
does not change. Panels are public in the debug channel, never ping, and never show
message content.

## Full backup

`/archive backup` opens one of three panels:

- **No unfinished backup:** a confirmation with the readable channels and known
  gaps. **Start backup** fixes the cutoff and turns the message into the progress
  panel. This is the only action that asks for confirmation.
- **A backup is queued or running:** its progress panel, moved to this message.
- **The newest backup stopped or failed:** its result with **Resume**,
  **Start over** (new cutoff, keeps archived data) and **Gap details**.

The progress panel refreshes every ten seconds with the current channel, channels
done, messages scanned and written, reaction lists completed, recent speed and the
cutoff.

| Heading              | Mark        | Meaning                                             |
| -------------------- | ----------- | --------------------------------------------------- |
| Waiting to start     | Blue arc    | Queued; starts on the worker's next poll            |
| Running, Stopping    | Blue arc    | **Stop** waits for a safe boundary                  |
| Complete             | Green check | Every channel finished                              |
| Complete (with gaps) | Yellow !    | Only known gaps remain, such as missing permissions |
| Stopped              | Gray dash   | Stopped by an operator; **Resume** continues        |
| Failed               | Red cross   | Shows a reason category; fix it, then **Resume**    |

- Large channels are scanned first. Periodic scans pause while a backup runs; live
  capture continues.
- **Resume** keeps the original cutoff and checkpoints. A restart or deployment
  resumes a running backup on its own.
- Transient Discord or database errors retry the channel automatically. Lasting
  failures are logged with a trace ID that also appears in the result.
- **Gap details** lists channels the bot cannot back up, grouped by reason.
  Categories and the Server Hub never appear; a forum appears only when the bot
  cannot read it.
- A full backup does not enable the periodic schedule.

## Status panel

`/archive status` shows one line per area: the newest full backup, the periodic
schedule, coverage and gaps, live capture, and capacity, with **Recent records**,
**Gap details** and **Refresh**.

- **Live capture** shows how long capture has been continuous, events waiting to be
  written (should stay near zero) and abandoned events. Above zero abandoned events,
  search the log for `Archive inbox event dead-lettered`; the next periodic scan
  rescans those channels.
- **Capacity** shows this guild's archive size and the host total against
  `archive_runtime.storage.budget_bytes`, sampled every few seconds; a yellow ! appears
  at 90%. Background work pauses before the budget is reached; live capture continues.
  Space pressure never deletes edit history or reaction lists.

## Periodic schedule

Periodic scans are off by default for every guild.

| Command                                     | Effect                                        |
| ------------------------------------------- | --------------------------------------------- |
| `/archive schedule`                         | Show status, interval and next run            |
| `/archive schedule enabled:true`            | Enable; a pass starts at once                 |
| `/archive schedule enabled:false`           | Stop new passes; a running pass pauses safely |
| `/archive schedule minutes:<1–10080>`       | Change the interval only                      |
| `/archive schedule enabled:true minutes:60` | Set the interval and enable together          |

- Each pass rereads messages since the previous pass, plus `overlap_minutes`, and
  posts one progress card in the debug channel that replaces the previous pass's card.
- A pass's card is titled **Periodic backup complete** (known gaps allowed) or
  **Periodic backup incomplete**; an incomplete pass is resumed by the next one.
  Failed passes retry sooner, backing off up to the interval.
- After three consecutive failed passes the debug channel gets one notice that
  mentions msg-archive's admins, and one recovered notice once a pass completes.
- After a restart or a lost Gateway connection the next pass also rescans the
  downtime; if events may have been lost, it runs a full reconciliation.

## Invalid-request protection

Discord bans the bot's IP for about an hour after 10,000 invalid requests (401, 403, 429) in ten minutes. At 1,000 the worker halves background reads and posts one
warning to each debug channel; at 5,000 it reads one at a time; below 200 it
recovers and posts one recovery notice. Live capture is never slowed. Find the
cause, such as a lost permission or revoked token, before raising concurrency.

## Activity reports

`/traffic` reads the archive and replies with dashboard images; any bot can enable it.
Each image carries a short description (the total, its peak and the top entries).

| Subcommand                                    | Shows                                                              |
| --------------------------------------------- | ------------------------------------------------------------------ |
| `overview`                                    | Server activity, trends, rankings, heat map and the top 3 messages |
| `channel channel:<channel> [include_threads]` | The same for one channel and its threads                           |
| `me`, `user user:<member>`                    | One member's activity, interactions, channels and heat map         |
| `apps [app]`                                  | Command, component and modal use per bot                           |
| `emoji`, `sticker`                            | Use of the server's current custom emoji and stickers              |

- `range` is `24h`, `7d` (default), `30d`, `90d` or `365d`; days follow the bot's
  `timeZone`. `visibility` is public by default, private for `user`.
- Only channels the requester can see are counted. A public reply counts only
  channels every reader of that channel can see, and never private threads; `emoji`
  and `sticker` count every channel but show none.
- Deleted messages count; bots, webhooks and system messages do not. Command use
  only covers interactions that left a public reply.
- Reports are incomplete until the first full backup finishes. A query over 60
  seconds stops and asks for a smaller range; one member and one long-range report
  per server run at a time.

## Logs worth knowing

| Log message                                           | Meaning                                               |
| ----------------------------------------------------- | ----------------------------------------------------- |
| `Archive source failed; retrying from its checkpoint` | Transient failure; the channel retries automatically  |
| `Archive source failed`                               | Retries exhausted or a non-transient error; see trace |
| `Archive inbox event dead-lettered`                   | A live change could not be applied; rescanned later   |
| `Archive Gateway gap could not be recorded`           | Capture state could not be saved for one guild        |
| `Archive job result could not be saved`               | A backup result write failed; it is retried           |
| `Archive pipeline performance`                        | Throughput counters, at most every 30 seconds         |

Before raising `archive_runtime.concurrency`, check `Archive pipeline performance`:
growing `scheduler.queued` with room in the pipeline means more readers help, while
growing `globalWaitMs` means Discord's limit is the bottleneck.

Stop the old msg-archive before starting a replacement; startup refuses to take
over while the previous owner may still be running. Do not delete its lease. After a
host reboot, or once the old process ID belongs to another process, the old owner
counts as stopped.
