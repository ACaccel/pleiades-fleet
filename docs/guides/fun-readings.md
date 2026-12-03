English | [繁體中文](../zh-TW/guides/fun-readings.md)

# Daily fun readings

`/fun gay user:<member>` gives a member a daily entertainment score from 0 to 100;
adding a different `user2` gives a pair score instead. Readings are for fun and do
not infer anyone's sexuality or relationships. Dates follow the bot's time zone.

## How the score is made

| Mode   | Rule                                                                                     |
| ------ | ---------------------------------------------------------------------------------------- |
| Single | A hash of the member and the date; about 5% of days land on 0–29, the rest on 30–100     |
| Pair   | A hash of both members in the given order and the date, 0–100, plus an interaction bonus |

`A x B` and `B x A` are different pairs with independent scores. The comment has
three tiers (0–39, 40–74, 75–100).

## Archive inputs

When the [message archive](message-archive.md) has data, the reading also uses the
last 30 complete days (today excluded):

- **Single:** the member's active days and the share of their messages with emoji
  change the seed, not the score directly. Message volume never awards points.
- **Pair bonus (at most 20):** mutual replies (up to 10), mutual @mentions (up to 5)
  and days both posted in the same channel (up to 5), counted in distinct days.

Only channels that the requester may see, and that every reader of a public reply
may see, are counted; private threads never count in a public reading. Missing
archive data or a slow query simply drops that input.

## Stable results

The first reading of a day is stored, so asking again gives the same result, even
on another bot or after a restart. A different set of visible channels can give a
different reading. Stored readings expire after three days and never enter the
archive.
