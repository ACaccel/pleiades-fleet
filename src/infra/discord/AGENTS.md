# Discord infrastructure

Shared Discord helpers; handlers and plugins build every message with them.

## Components V2 kit

[`v2/`](v2/index.ts) holds the building blocks. A V2 message
(`MessageFlags.IsComponentsV2`) has no `content` or embeds, at most 40 components
counting nested ones and 4000 characters across its text displays. Every payload sets
`allowedMentions`; mention rules: [`src/handlers/AGENTS.md`](../../handlers/AGENTS.md#mention-safety).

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

## Live cards

A live card never edits from the button press: Discord allows about five edits per
five seconds per channel. The press stores its change, answers privately and asks
[`CardRefresher`](../../core/scheduling/card-refresher.ts) (`TOKENS.CardRefresher`) to
redraw from the stored record, never from the press's snapshot; closing edits (draw,
cancel, close, judgement) go through `settle` so they land last.

## Presentation colours

[`presentation-colors.ts`](presentation-colors.ts) owns `EMBED_COLORS` and the feature
palettes mapped onto it; [`statusMark`](status-marks.ts) owns status-line marks (each bot's
uploaded emoji, Unicode until synced). Choose by state before feature identity, and make
text and buttons carry the state too.

## Input safety

- Members and roles are picked with [modal selects](modal-select.ts), never typed as mentions.
- Role buttons recheck [`isSelfAssignableRole`](self-assignable-role.ts) on every click.
