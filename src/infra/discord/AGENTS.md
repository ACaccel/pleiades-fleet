# Discord infrastructure

Shared Discord helpers; handlers and plugins build every message with them.

## Components V2 kit

[`v2/`](v2/index.ts) holds the building blocks. A V2 message
(`MessageFlags.IsComponentsV2`) has no `content` or embeds, at most 40 components
counting nested ones and 4000 characters across its text displays; mentions in its
text notify, so every payload sets `allowedMentions`.

| Helper                                                                     | Use                                                                            |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `noticeContainer`                                                          | Success, warning, error or info container, optionally with one button          |
| `sectionWithButton`, `textBlock`, `divider`, `buttonRow`, `actionButton`   | Text rows with a button beside them                                            |
| `v2Message`, `v2Edit`                                                      | New payloads; edits that clear `content`/`embeds`, converting a legacy message |
| `pageWindow`, `pageBounds`, `pageControls`                                 | In-place pagination through `update`; custom IDs unique per message            |
| `joinWithinLimit`, `takeWithinBudget`, `countV2Components`, `v2TextLength` | Degrade to an "N more" line instead of exceeding limits                        |
| `sendFailureText`                                                          | Failure text that never edits a V2 message                                     |

- Navigation views (help, lists, panels) edit one message in place with `update`, keeping
  state in [`encodeId`](custom-id.ts) custom IDs; a legacy message converts on its next press.
- Never answer a failure with `editReply({ content })` on a V2 message; use
  `replyForError` or `sendFailureText`.
- Vote cards share [`vote-card.ts`](../../application/moderation-vote/vote-card.ts).

## Mentions

Cards default to `allowedMentions: { parse: [] }`; a message that must ping is a
plain-text line (mobile push shows `content`, not V2 text) sent before the card.
Per-feature rules: [`src/handlers/AGENTS.md`](../../handlers/AGENTS.md#mention-safety).

## Live cards

Cards that change on every button press (giveaways, activities, roll calls, votes,
temp-role claims) never edit directly from the press, because Discord allows about five edits
per five seconds per channel:

1. The press stores its change and answers privately at once.
2. It asks the bot's [`CardRefresher`](../../core/scheduling/card-refresher.ts)
   (`TOKENS.CardRefresher`) to redraw; requests within 3 seconds collapse into one
   trailing edit, one edit in flight per card.
3. A redraw re-reads the record and renders stored state, never the press's snapshot.
4. Closing edits (draw, cancel, close, judgement) go through `settle`, which waits for
   the edit in flight, replaces any pending redraw and lands last.

Pending redraws are in memory only and dropped on shutdown.

## Presentation colours

[`presentation-colors.ts`](presentation-colors.ts) owns `EMBED_COLORS` and the feature
palettes mapped onto it; [`statusMark`](status-marks.ts) owns status-line marks (each bot's
uploaded emoji, Unicode until synced). Choose by state before feature identity, and make
text and buttons carry the state too.

## Other helpers

[HTTP client](../http/index.ts), [`fetchCdnBytes`](image-download.ts), [option readers](options.ts),
[modal selects](modal-select.ts) (members and roles are picked, never typed as mentions),
[`isSelfAssignableRole`](self-assignable-role.ts), rechecked on every role-button click, and [`describeInteraction`](interaction-feature.ts), each interaction's stable feature id.
