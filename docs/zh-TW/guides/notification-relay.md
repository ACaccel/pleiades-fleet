[English](../../guides/notification-relay.md) | 繁體中文

# 送出通知

Konata 的通知轉發讓同一台主機上的任何服務把一張卡片發到 Discord 頻道，並持續編輯它。它不認識呼叫端：部署、警示與報表送的是同一種請求。啟用方式與 route 設定見 [runbook](../ops/runbook.md#通知轉發)。

```bash
curl -X PUT "http://127.0.0.1:$NOTIFY_API_PORT/notifications/<route>/<key>" \
  -H "Authorization: Bearer $NOTIFY_API_KEY" -H 'Content-Type: application/json' \
  -d '{"source":"backup","title":"Nightly backup","tone":"success","fields":[{"label":"Result","value":"12 GB in 4m"}]}'
```

`<route>` 是 `notificationRoutes` 裡的名稱；`<key>` 由呼叫端自訂（英數字與 `.`、`_`、`-`，最多 100 個字元）。同一組 route 與 key 的第一次請求會發出訊息，之後每一次都是編輯該訊息，因此重試不會重複發文。要發新訊息就換一個 key。編輯不會再次通知頻道成員；事件有新進展而需要提醒時，請用新的 key 搭配 `replyTo` 送出。

## 請求內容

| 欄位          | 用途                                                                  |
| ------------- | --------------------------------------------------------------------- |
| `title`       | 標題，唯一必填的欄位；有 `url` 時會加上連結                           |
| `description` | 標題下方的文字，最多 3000 個字元                                      |
| `url`         | 標題連結，限 `http` 或 `https`                                        |
| `tone`        | 卡片顏色：`neutral`（預設）、`info`、`success`、`warning` 或 `danger` |
| `fields`      | 最多 8 行 `{label, value}`，例如狀態或接下來該做什麼                  |
| `stages`      | 最多 10 個 `{label, state}` 步驟，各自依狀態畫上記號                  |
| `source`      | 送出通知的服務名稱，顯示在時間旁                                      |
| `replyTo`     | 同一路由上先前某則通知的 key；新訊息會以回覆它的方式發出              |
| `occurredAt`  | 這次更新產生的時間（ISO 8601 UTC）；延遲送達時會標示                  |

步驟的 `state` 是 `pending`、`running`、`done`、`failed` 或 `skipped`。卡片上的每個字都由呼叫端提供，語言也由呼叫端決定；轉發端只加上時間。不認得的欄位會被拒絕，確切的長度上限見 [`request.ts`](../../../src/plugins/notification-relay/internal/request.ts)。

`replyTo` 只在訊息第一次發出時生效。先前的訊息已不存在，或 konata 無權讀取該頻道的歷史訊息時，訊息會直接發出、不帶回覆。

## 金鑰

請讓每個呼叫端使用自己的金鑰：金鑰外洩時只影響該呼叫端的 route，輪替時也只牽涉一個服務。

```bash
NOTIFY_API_KEYS=deploys=<key>,alerts=<key>
```

```json
"notificationRoutes": {
  "site-deploy": { "guildId": "...", "channelId": "...", "callers": ["deploys"] }
}
```

列出 `callers` 的 route 只接受這些名稱的金鑰。沒有 `callers` 的 route 只接受共用金鑰 `NOTIFY_API_KEY`，適合只有一個呼叫端的主機。route 指名的呼叫端沒有金鑰時 konata 不會啟動，因此請先加入金鑰，再加入 route。

## 回應

`200` 回傳 `{"messageId", "created"}`。`400` 會列出不合格的欄位，`401` 是不認得的金鑰，`403` 是該 route 不接受這把金鑰，`404` 是 route 不存在；這幾種重試也不會成功。`502` 與 `503` 是暫時性的：稍後再送同一個請求即可。
