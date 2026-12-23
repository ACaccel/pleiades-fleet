[English](../configuration.md) | 繁體中文

# 設定

每個 bot 從環境讀取機密與路徑，從 `config.json` 讀取部署設定；Tomori 與 Nijika 另有在 [`/settings`](guides/settings.md) 編輯的各伺服器偏好。請從 bot 的 `config.example.json` 與 `.env.example` 開始，在同一個目錄複製成 `config.json` 與 `.env`；Discord ID 一律使用 JSON **字串**，並讓 `config.json` 與 `.env` 不進入 Git。

## 設定層級

| 層級                        | 內容                                                                      | 編輯者       | 生效時機                   |
| --------------------------- | ------------------------------------------------------------------------- | ------------ | -------------------------- |
| 處理程序環境                | 機密、連接埠、路徑；在 [LCM](operations.md#部署) 上是執行個體的環境變數檔 | 維運人員     | 重新啟動                   |
| `src/bot/<bot>/.env`        | 本機開發用的同一組 key                                                    | 開發者       | 重新啟動                   |
| `config.json`               | 指令、各 guild 的頻道與身分組對應、功能區塊、上限                         | 維運人員     | 重新啟動；指令也需重新註冊 |
| `/settings`（guild 資料庫） | 各伺服器的功能、範圍、頻道、語言、時區                                    | 伺服器管理員 | 立即                       |

優先順序由高到低：

| 情況                               | 以何者為準                                                                            |
| ---------------------------------- | ------------------------------------------------------------------------------------- |
| 同一個 key 同時出現在環境與 `.env` | 處理程序環境；`.env` 可以不存在                                                       |
| `/settings` 提供的偏好             | 伺服器已儲存的設定；`config.json` 只會在首次啟動時為伺服器提供一次初始值              |
| 功能或上限                         | `config.json`（供應商、代理清單、預覽數量、冷卻下限）；`/settings` 只能在其範圍內調整 |
| 機密、端點、已安裝的指令           | 僅由環境與 `config.json` 決定；`/settings` 無法變更                                   |

[`env.ts`](../../src/core/config/env.ts) 負責驗證環境，嚴格的 schema 負責驗證 `config.json`：無效的值或未知的 key 會讓啟動中止。各 bot 可用的所有 `config.json` 欄位見自動產生的[參考文件](../reference/config.md)（英文）。

## 環境變數

| Key                                                                                   | 必要性 / 預設值                                                                                                               |
| ------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `TOKEN`, `CLIENT_ID`                                                                  | 必填的 Discord token 與 application ID                                                                                        |
| `MONGO_URI`                                                                           | 必填，gopher 除外；只寫伺服器與選項，不含資料庫路徑                                                                           |
| `MONGO_READY_TIMEOUT_SECONDS`                                                         | 登入前等待 MongoDB，預設 `120`；`0` 表示略過；逾時則以 exit code 1 結束                                                       |
| `MONGO_RECOVERY_INTERVAL_MS`                                                          | guild 資料庫復原輪詢間隔，預設 `60000`                                                                                        |
| `MONGO_MAX_POOL_SIZE`, `MONGO_SERVER_SELECTION_TIMEOUT_MS`, `MONGO_SOCKET_TIMEOUT_MS` | 每個 bot 共用的單一 client：連線池上限 `50`；等待伺服器 `30000` ms；socket 逾時 `0`（不限）                                   |
| `NODE_ENV`, `LOG_LEVEL`                                                               | `development`（預設）、`test`、`production`；`info`（預設）或其他 pino 等級                                                   |
| `LOG_DIR`                                                                             | 檔案 log 根目錄，預設 `logs`，可用相對於工作目錄的路徑或絕對路徑；空值：只輸出到 stdout；前後有空白時啟動會中止               |
| `LOG_RETENTION_DAYS`                                                                  | 檔案 log 保留天數，預設 `90`；`0` 表示全部保留                                                                                |
| `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `XAI_API_KEY`                | 你使用的 LLM 供應商的 key；哪些必填由 konata 的 [`ai.models`](#功能區塊) 決定                                                 |
| `CWA_API_KEY`                                                                         | Nijika/Tomori 的 CWA 地震報告；可至 opendata.cwa.gov.tw 免費申請 key                                                          |
| `EARTHQUAKE_ALERT_PORT`, `EARTHQUAKE_ALERT_KEY`                                       | Nijika/Tomori 預警 API 的連接埠與 bearer key（32 字元以上）                                                                   |
| `NOTIFY_API_PORT`, `NOTIFY_API_KEY`, `NOTIFY_API_KEYS`                                | Konata 通知轉發的連接埠與[金鑰](guides/notification-relay.md#金鑰)（每把 32 字元以上）                                        |
| `MONGO_INSPECT_URI`                                                                   | nijika `/db` 使用的唯讀 MongoDB 帳號；啟用 `db` 後為必填                                                                      |
| `PLEIADES_CONFIG_FILE`                                                                | `config.json` 的絕對路徑，預設 `src/bot/<bot>/config.json`（release 中為 `dist/`）                                            |
| `PLEIADES_DATA_DIR`                                                                   | 附件快取與伺服器圖片的可寫入根目錄，預設 `./data`                                                                             |
| `PLEIADES_BOT`                                                                        | 未指定參數時，`bin/start.cjs` 要啟動的 bot                                                                                    |
| `PLEIADES_READY_FILE`                                                                 | supervisor 可要求建立的啟動標記；不是健康檢查                                                                                 |
| `HEALTH_PORT`                                                                         | 只提供 [`/healthz`](operations.md#健康檢查) 的 loopback 連接埠；不可與 API 連接埠相同（API 連接埠本身也提供它）               |
| `PLEIADES_FONT_DIR`                                                                   | 字型目錄（絕對路徑）；由 launcher 設定，未設定時使用工作目錄下的 `.fonts`                                                     |
| `PLEIADES_NODE_PREFIX`, `CONDA_EXE`                                                   | launcher 使用的 Node runtime，以及 `scripts/setup-mongo.sh` 使用的 Conda；見 [README 快速開始](../../README.zh-TW.md#mongodb) |

## 常用 `config.json` 欄位

| 欄位                          | 用途                                                                           |
| ----------------------------- | ------------------------------------------------------------------------------ |
| `admin`                       | bot 管理員的使用者 ID：`/ai whitelist`、匿名 `/talk`、`/db`、`/archive`、通知  |
| `language`                    | `zh-TW`（預設）或 `en`，也套用於已註冊的指令文字                               |
| `timeZone`                    | 報表月曆與日期使用的 IANA 時區，預設 `UTC`                                     |
| `commands`                    | 要提供的指令 ID；使用 `feed`、`thread` 這類分組根指令，不可寫子指令路徑        |
| `disabled_command_routes`     | 不提供的分組指令路徑，例如 `fun gay` 或 `role temp create`，須屬於已列出的指令 |
| `guilds.<id>.channels`        | 符號頻道名稱對應到頻道 ID                                                      |
| `guilds.<id>.permission_rank` | [頻道隱私](#頻道隱私)等級與成員許可等級                                        |

停用的路徑不會出現在 Discord 與 `/help`，舊註冊被呼叫時會私下拒絕；項目若不是已列出指令的路徑，啟動會失敗。變更任一欄位後，請[重新註冊指令](operations.md#註冊-slash-command)。

### 符號頻道

| 名稱       | 用於                                      |
| ---------- | ----------------------------------------- |
| `debug`    | 指令紀錄、啟動通知、封存面板與通知        |
| `event`    | 事件鏡像（編輯、刪除、成員與身分組異動）  |
| `giveaway` | `/giveaway create destination:configured` |

缺少頻道對應時，該項輸出會被略過。Tomori 與 Nijika 不使用這些頻道；請在 `/settings` 設定它們的目的地與地震通知。

## 功能區塊

每個區塊都由此處連結的 schema 驗證，欄位與預設值以該 schema 為準；對應的 `config.example.json` 則提供可用的範例值。

| 區塊                                            | Bot                    | Schema                                                                                                                       |
| ----------------------------------------------- | ---------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `social_link_preview` (+ `gallery`)             | nijika, tomori         | [`social-link-preview/config.ts`](../../src/plugins/social-link-preview/config.ts)                                           |
| `social_feed`                                   | nijika, tomori         | [`social-feed/config.ts`](../../src/plugins/social-feed/config.ts)                                                           |
| `guild_events`                                  | nijika, tomori         | [`guild-events/config.ts`](../../src/plugins/guild-events/config.ts)                                                         |
| `auto_reply`                                    | nijika, tomori         | [`auto-reply/config.ts`](../../src/plugins/auto-reply/config.ts)                                                             |
| `guild_settings`                                | nijika, tomori         | [`guild-settings.ts`](../../src/bot/guild-settings.ts)                                                                       |
| `thread_moderation`                             | nijika, tomori         | [`thread-moderation.ts`](../../src/bot/thread-moderation.ts)；需要 `MONGO_URI`                                               |
| `bug_report`                                    | nijika, tomori         | [`bug-report/config.ts`](../../src/application/bug-report/config.ts)                                                         |
| `temp_role`                                     | nijika, tomori         | [`role/shared/config.ts`](../../src/handlers/commands/role/shared/config.ts)                                                 |
| `level_roles`                                   | nijika, tomori         | [`level/shared/config.ts`](../../src/handlers/commands/level/shared/config.ts)                                               |
| `earthquake_alert`                              | nijika, tomori         | [`alert-config.ts`](../../src/plugins/earthquake/internal/alert-config.ts)                                                   |
| `usage`                                         | konata, nijika, tomori | [`usage/config.ts`](../../src/application/usage/config.ts)                                                                   |
| `ai`                                            | konata                 | [`ai/policy.ts`](../../src/application/ai/policy.ts)                                                                         |
| `notificationRoutes`                            | konata                 | [`notification-relay/internal/config.ts`](../../src/plugins/notification-relay/internal/config.ts)                           |
| `ops_digest`                                    | konata                 | [`ops-digest/config.ts`](../../src/application/ops-digest/config.ts)；需要 `usage.hubGuildId`                                |
| `llm_auto_reply`, `identity_sync`               | gopher                 | [`llm-auto-reply`](../../src/plugins/llm-auto-reply/config.ts), [`identity-sync`](../../src/plugins/identity-sync/config.ts) |
| `backup_server`, `archive_runtime`              | msg-archive            | [`message-backup/config.ts`](../../src/plugins/message-backup/config.ts)                                                     |
| `backup_interval_minutes`, `backup_log_enabled` | msg-archive            | [`msg-archive.ts`](../../src/bot/msg-archive/msg-archive.ts)                                                                 |
| `archive_policy`                                | msg-archive            | [`archive/policy.ts`](../../src/core/archive/policy.ts)                                                                      |

schema 無法表達的注意事項：

- **等級身分組依賴 MEE6。** `/level detail` 與 `/level sync` 讀取 MEE6 沒有公開文件的排行榜；輪詢過於頻繁的用戶端會被封鎖，端點也可能失效。
- **Konata 的 `ai.models`。** `default` 或 `allowed` 中提到的每個供應商都需要對應的 key（`XAI_API_KEY`、`OPENAI_API_KEY`、`ANTHROPIC_API_KEY`、`GEMINI_API_KEY`），否則 konata 會在啟動時結束。沒有 `ai.models` 區塊時，啟動不需要任何 key。
- **圖庫閱讀器**（nhentai、wnacg、E-Hentai）只會在年齡限制頻道運作；`gallery.prefetchPages` 請保持適中，因為 E-Hentai 會封鎖速度過快的用戶端。
- **封存政策**的變更只套用於新訊息，不會刪除已儲存的訊息。
- **使用量統計**長期保留每個 guild 每天各功能的次數，並依成員 ID 記錄每天的發言數與使用 bot 次數，保留 `memberRetentionDays`（365）天；不存訊息內容。`hubGuildId` 指定的 guild 資料庫會列出每個 bot 所在的 guild，供[維運摘要](operations.md#每日摘要)使用；摘要只列出數字，不列出成員 ID。
- **Gopher** 在 `enabled` 為 true 時需要 `llm_auto_reply.endpoint`（沒有預設值），且只在啟動時讀取一次；變更後請重新啟動。它的回答會以「回覆」觸發訊息的方式送出且不會提及對方；在 `commands` 列出 `menu_delete_msg`，觸發訊息的作者就能刪掉不恰當的回答。

## 頻道隱私

`guilds.<id>.permission_rank` 以靜態等級補強 Discord 權限：`channels` 將頻道對應到等級（預設 `0`，沿父層繼承），`roles` 將身分組對應到許可等級（成員取其最高者），`features` 以 `{ maxChannelRank }` 限制功能的上限（`null` 表示不設限）。`/traffic` 這類資料指令不會回報高於讀取者許可等級的頻道。

等級只管 bot 會發布什麼，不管主機儲存什麼：log、`PLEIADES_DATA_DIR` 下的附件快取與已刪除附件的封存，都可能含有私人頻道的內容，因此請限制對主機檔案系統的存取。

## 本機 HTTP API

| API      | Bot            | 啟用                           | 契約                                                                         |
| -------- | -------------- | ------------------------------ | ---------------------------------------------------------------------------- |
| 地震預警 | nijika, tomori | [維運](operations.md#地震警報) | [`alert-request.ts`](../../src/plugins/earthquake/internal/alert-request.ts) |
| 通知轉發 | konata         | [維運](operations.md#通知轉發) | [`request.ts`](../../src/plugins/notification-relay/internal/request.ts)     |

兩者都只綁定 `127.0.0.1`，並在讀取請求前先檢查 bearer key。每個 bot 處理程序都需要各自未被占用的連接埠與 key。
