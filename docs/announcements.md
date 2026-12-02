# Announcements

Tomori and Nijika's `/announce` lets staff write an announcement in a form, preview
it privately, publish it now or schedule it, and later edit, reschedule or delete it.
Previews and published posts are Components V2 cards (a container with an accent
colour, text, an optional image gallery and an optional author line); no classic
embeds are used. Enable the `announce` command ID in the bot's `commands` list and
register commands with `npm run register -t <bot>`.

## Who can publish

| Member                                                                                    | May publish and manage |
| ----------------------------------------------------------------------------------------- | ---------------------- |
| Server owner, members with **Manage Server**, the bot's `admin` IDs                       | Always                 |
| Members of any [announcement publisher role](tomori-settings.md#announcement-preferences) | Yes                    |
| Everyone else                                                                             | No                     |

Every command, button and form fetches the member again and rechecks this; any
publisher may manage any post. The `announcements` feature switch (on by default)
gates `/announce create` in the invoking channel and publishing into the
destination channel, using the usual channel scope. `/announce manage`, edits,
cancellation and deletion stay available while it is off, so existing posts can
still be cleaned up; a scheduled post whose destination is off when it comes due
fails with that reason.

## Writing and publishing

1. `/announce create [image]` opens a form. The image is a slash option because
   forms cannot take uploads; it cannot be changed later.
2. Submitting shows a private preview: the card exactly as members will see it,
   then a summary line (channel, role, publish time) and any problems, with
   **Schedule**/**Publish now**, **Edit content**, **More options** (colour and author
   line) and **Cancel**. Publishing is disabled while a problem remains.
3. After publishing or scheduling, the preview turns into the post's card with the
   controls [`/announce manage`](#managing-posts) offers for its status: **Go to
   announcement**, **Edit content** and **Delete** once published.

| Field        | Rule                                                                                                                       |
| ------------ | -------------------------------------------------------------------------------------------------------------------------- |
| Channel      | Required; text or announcement channel                                                                                     |
| Title        | Optional; one line, at most 100 characters, shown as a heading                                                             |
| Body         | Required; at most 3000 characters, Markdown allowed                                                                        |
| Role         | Optional; one role, never `@everyone`                                                                                      |
| Publish time | Blank publishes now; otherwise `YYYY-MM-DD HH:mm` in the server's time zone, in the future and at most 30 days ahead       |
| Image        | PNG, JPEG, GIF or WebP up to 8 MiB                                                                                         |
| Colour       | Blue (default), green, yellow, red, purple or grey, from the [shared palette](architecture.md#discord-presentation-colors) |
| Author line  | `-# Posted by @author`, shown by default                                                                                   |

The time zone is the server's [general setting](tomori-settings.md#general-preferences),
else the deployment `timeZone`. A wall-clock time that does not exist there (for
example inside a daylight-saving gap) is refused rather than shifted. The 3000-character
body leaves room inside Discord's 4000-character limit per message for the preview's
summary and problem lines; lists stay within the 40-component limit.

## Permission checks

Checked for the preview, again when staff confirm, and again when a scheduled post
publishes:

- The bot needs **View Channel** and **Send Messages** in the channel, plus **Attach
  Files** when the post has an image.
- The publisher needs **View Channel** and **Send Messages** there and must still be
  allowed to publish. For a scheduled post the publisher is its author; for
  **Publish now** it is the member who pressed it.
- The role must exist. A role that is not mentionable pings only with **Mention
  @everyone, @here and All Roles**, which both the bot and the publisher must hold;
  otherwise the post is refused with that reason instead of posting without a ping.

## Mentions

The role mention is a text display above the card, and the message's allowed
mentions are exactly that role (`{ parse: [], roles: [role] }`); mentions inside the
title or body never ping. Previews and staff panels ping nobody. Editing a published
post does not ping again.

## Managing posts

`/announce manage` privately lists scheduled, publishing, failed and missed posts in
publish-time order, then posts published in the last 30 days, newest first: ten a
page with time, channel, title and author. Choosing one shows its card:

| Status                    | Controls                                                   |
| ------------------------- | ---------------------------------------------------------- |
| Scheduled, failed, missed | Edit content, change time, publish now, cancel (confirmed) |
| Published                 | Go to announcement, edit content, delete (confirmed)       |
| Cancelled, deleted        | None; not listed                                           |

- **Edit content** changes the channel, title, body and role of a pending post, or
  the title and body of a published one, which is edited in place and keeps its
  image and role. Colour and author line are fixed once the post is stored.
- Forms about stored posts carry a one-use nonce bound to the member, post, action
  and the revision the form showed; a form opened before someone else's change is
  refused as a conflict.
- Deleting a published post deletes its message; a message someone already removed
  counts as deleted.

## Scheduling and recovery

A scheduled post is a timer at its publish time. The plugin reschedules every
scheduled post on startup and after a guild's database recovers. Publishing first
switches the post from `scheduled` to `publishing` with a conditional update, so a
timer, a recovery and a staff action racing for one post publish it once.

| Situation after downtime                              | Result                                                                    |
| ----------------------------------------------------- | ------------------------------------------------------------------------- |
| Publish time passed at most 24 hours ago              | Published late at startup                                                 |
| Publish time passed more than 24 hours ago            | Marked `missed`; staff can change the time or publish now                 |
| Post was `publishing` when an earlier process stopped | Marked `failed` (interrupted); not retried, since it may have been posted |

Unsent drafts live in memory for 30 minutes and are lost on restart; nothing is
stored before **Schedule** or **Publish now**.

## Image storage

Discord attachment URLs carry signatures that expire, so a post published hours or
days later cannot point at the upload. The preview shows the upload's URL; when
staff confirm, the bot downloads the image (Discord CDN hosts only, no redirects,
15-second deadline, 8 MiB cap) and accepts it only if its bytes start with a PNG,
JPEG, GIF or WebP signature, whatever type the upload declared. The bytes are stored
in the post's document and uploaded with the message as
`attachment://announcement.<ext>`; edits keep that attachment. The bytes are removed
when the post is published or cancelled; failed and missed posts keep them so they
can still be published, until they are cancelled or purged.

Storing only the URL would break scheduled posts; re-hosting in a staging channel
would need another configured channel and its permissions; 8 MiB stays well within
MongoDB's 16 MiB document limit, so GridFS is unnecessary.

## Storage and retention

Posts live in each guild database's `announcements` collection, isolated by bot ID;
`/db` lists it. A TTL index on `purge_at` removes published, cancelled and deleted
posts 90 days after they end, failed and missed posts 30 days after they fail, and a
scheduled post at the latest 90 days after its publish time. See
[persisted models](contributing/persisted-models.md).
