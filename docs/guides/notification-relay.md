English | [繁體中文](../zh-TW/guides/notification-relay.md)

# Sending notifications

Konata's notification relay lets any service on the same host post a card to a
Discord channel and keep editing it. It knows nothing about its callers: a
deployment, an alert and a report send the same request. Enable it and add
routes as the [runbook](../ops/runbook.md#notification-relay) describes.

```bash
curl -X PUT "http://127.0.0.1:$NOTIFY_API_PORT/notifications/<route>/<key>" \
  -H "Authorization: Bearer $NOTIFY_API_KEY" -H 'Content-Type: application/json' \
  -d '{"source":"backup","title":"Nightly backup","tone":"success","fields":[{"label":"Result","value":"12 GB in 4m"}]}'
```

`<route>` is a name from `notificationRoutes`; `<key>` is chosen by the caller
(letters, digits, `.`, `_`, `-`; at most 100). The first request for a route and
key posts a message, and every later one edits it, so a retry never posts twice.
Use a new key for a new message. Edits do not notify channel members again; to
notify them about a development, send a new key with `replyTo`.

## Request body

| Field         | Purpose                                                                    |
| ------------- | -------------------------------------------------------------------------- |
| `title`       | Heading, the only required field; linked when `url` is set                 |
| `description` | Text under the heading, at most 3000 characters                            |
| `url`         | `http` or `https` link for the heading                                     |
| `tone`        | Card colour: `neutral` (default), `info`, `success`, `warning` or `danger` |
| `fields`      | Up to 8 `{label, value}` lines, such as a status or what to do next        |
| `stages`      | Up to 10 `{label, state}` steps, each drawn with the mark of its state     |
| `source`      | Name of the sending service, shown beside the time                         |
| `replyTo`     | Key of an earlier notification on the route; the new message replies to it |
| `occurredAt`  | When the update was produced (ISO 8601 UTC); a late delivery is marked     |

A stage `state` is `pending`, `running`, `done`, `failed` or `skipped`. Every
word on the card is the caller's, in the caller's language; the relay adds only
the time. Unknown fields are rejected, and the exact limits are in
[`request.ts`](../../src/plugins/notification-relay/internal/request.ts).

`replyTo` applies when the message is first posted. If the earlier message is
gone, or konata may not read the channel's history, the message is posted
without the reply.

## Keys

Give each caller its own key, so a leaked key exposes one caller's routes and
rotating it concerns one service:

```bash
NOTIFY_API_KEYS=deploys=<key>,alerts=<key>
```

```json
"notificationRoutes": {
  "site-deploy": { "guildId": "...", "channelId": "...", "callers": ["deploys"] }
}
```

A route that lists `callers` accepts only the keys of those names. A route
without `callers` accepts only the shared key `NOTIFY_API_KEY`, which suits a
host with a single caller. Konata does not start when a route names a caller
without a key, so add the key before the route.

## Responses

`200` returns `{"messageId", "created"}`. `400` names the invalid fields, `401`
is an unknown key, `403` a key the route does not accept and `404` an unknown
route; none of these succeed on a retry.
`502` and `503` are temporary: send the same request again later.
