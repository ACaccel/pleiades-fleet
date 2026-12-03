English | [繁體中文](../zh-TW/guides/announcements.md)

# Announcements

Tomori and Nijika's `/announce` lets staff write an announcement, preview it
privately, publish it now or schedule it up to 30 days ahead, and later edit,
reschedule or delete it. Add `announce` to the bot's `commands` and register commands.

## Who can publish

The server owner, members with **Manage Server**, the bot's admins and members of
any [publisher role](settings.md#announcements) may publish and manage every post.
Each command, button and form rechecks this. The `announcements` switch controls
where new posts may go; editing and deleting existing posts works even when it is off.

## Writing and publishing

1. `/announce create [image]` opens a form. Attach the image here; forms cannot
   take uploads and the image cannot be changed later.
2. Submitting shows a private preview exactly as members will see it, with a summary,
   any problems, and **Publish now** or **Schedule**, **Edit content**,
   **More options** (colour and author line) and **Cancel**.
3. After publishing or scheduling, the preview becomes the post's management card.

| Field        | Rule                                                                              |
| ------------ | --------------------------------------------------------------------------------- |
| Channel      | Required; text or announcement channel                                            |
| Title        | Optional; one line, at most 100 characters                                        |
| Body         | Required; at most 3000 characters, Markdown allowed                               |
| Role         | Optional; one role to ping, never `@everyone`                                     |
| Publish time | Blank publishes now; else `YYYY-MM-DD HH:mm` in the server's time zone, ≤ 30 days |
| Image        | PNG, JPEG, GIF or WebP up to 8 MiB                                                |
| Colour       | Blue (default), green, yellow, red, purple or grey                                |
| Author line  | "Posted by @author", shown by default                                             |

The time zone is the server's [setting](settings.md#language-and-time-zone) or
the deployment default; a time that does not exist there is refused.

## Permissions and mentions

Checked at preview, at confirmation and again when a scheduled post publishes:

- The bot and the publisher need **View Channel** and **Send Messages** in the
  channel; the bot also needs **Attach Files** for an image.
- A role that is not mentionable pings only if both the bot and the publisher have
  **Mention @everyone, @here and All Roles**; otherwise the post is refused.

A post with a role is two messages: a short line with the role mention and the
title (so mobile notifications show readable text), then the card, which pings
nobody. Mentions inside the title or body never ping, and edits never ping again.

## Managing posts

`/announce manage` lists pending, failed and missed posts, then posts published in
the last 30 days, ten per page.

| Status                    | Controls                                                   |
| ------------------------- | ---------------------------------------------------------- |
| Scheduled, failed, missed | Edit content, change time, publish now, cancel (confirmed) |
| Published                 | Go to announcement, edit content, delete (confirmed)       |

A published post keeps its image, role, colour and author line; only its title and
body can change. Deleting removes both the card and the ping line. A form opened
before someone else changed the post is refused as a conflict.

## Downtime

Scheduled posts survive restarts.

| After downtime                             | Result                                                  |
| ------------------------------------------ | ------------------------------------------------------- |
| Publish time passed at most 24 hours ago   | Published late at startup                               |
| Publish time passed more than 24 hours ago | Marked missed; staff can change the time or publish now |
| Interrupted while publishing               | Marked failed and not retried, since it may have posted |

Unsent drafts last 30 minutes and are lost on restart. Ended posts are deleted
after 30 to 90 days.
