[English](../operations.md) | 繁體中文

# 維運

部署、設定、監控與復原 bot。各項設定本身見[設定](configuration.md)；搬遷到另一台主機見[遷移手冊](tools/migration/README.md)。

## 部署

[LCM](https://github.com/ACaccel/LCM) 是另一個自行架設的部署專案。push 到 `main` 並通過 CI 後，它會建置一份唯讀 release，並以 systemd 服務 `pleiades` 執行，每個 bot 一個執行個體（`pleiades@<bot>`）。repository 沒有其他部署工具；任何 supervisor 都能透過 release 的 [launcher](#launcher) 執行它。

### 建置

```bash
npm run build:release   # Node 24 and npm on PATH, network access; no Conda, no tests
```

建置會寫出 `.release/`：

| 路徑            | 內容                                                                  |
| --------------- | --------------------------------------------------------------------- |
| `bin/start.cjs` | [launcher](#launcher)                                                 |
| `dist/`         | 由 `src/` 編譯出的 JavaScript 與 source map，以及語系檔               |
| `package*.json` | 相依套件 lock，以及只含正式環境相依套件的 `node_modules/`             |
| `fonts/`        | `NotoSansCJKtc-VF.ttf`、`NotoColorEmoji.ttf` 與其授權檔 `OFL-1.1.txt` |

有任何型別錯誤時建置就會失敗。若有設定 `$LCM_INPUTS_DIR/fonts`，字型取自該處，否則取自本機字型目錄。建置最後會在另一個目錄中用 `start.cjs --check` 載入每個 bot，藉此證明整個目錄樹是自足的。CI 的 `release` job 執行相同的建置。

### Launcher

`node bin/start.cjs [--check] [<bot>]` 會啟動由引數或 `PLEIADES_BOT` 指定的已編譯 bot；沒有編譯結果的名稱會以 exit code 2 結束。它會把 `NODE_ENV` 預設為 `production`，`PLEIADES_FONT_DIR` 預設為 `<release>/fonts`。`--check` 會載入程式碼、字型與設定，印出 `ok <bot>` 後結束，不會連線到 Discord。

### LCM 文件

```yaml
spec:
  type: service
  adapter: managed
  config:
    source:
      {
        url: https://github.com/ACaccel/pleiades-fleet.git,
        branch: main,
        build: npm run build:release,
        timeout: 20m,
      }
    artifact: .release/
    runtime: node24
    start: bin/start.cjs
    startArgs: [konata] # one per instance; PLEIADES_BOT is equivalent
```

主機會授予建置一個名為 `fonts` 的輸入，內含兩個字型檔（`lcm host allow ... --input fonts=<dir>`）。

### Smoke 測試

部署前，用真實的 `.env` 與網路連線檢查 bot：

```bash
npm run smoke                     # nijika by default
npm run smoke -- --bot konata
SMOKE_TIMEOUT_MS=60000 npm run smoke -- --bot tomori
```

它會驗證環境、用設定好的憑證 ping MongoDB，並登入 Discord。每個步驟逾時為 30 秒；失敗時會指出是哪個步驟並以 1 結束。它不會測試指令、外掛或 HTTP route。

### 更新與 rollback

LCM 從 `main` 重新建置並保留先前的 release。rollback 只還原程式碼與相依套件，不還原設定、資料庫寫入或 Discord 訊息；rollback 前請先查看 [changelog](../../CHANGELOG.md) 與被還原 commit 的 `BREAKING CHANGE:` footer。被部署中斷的 msg-archive 完整備份會自動續跑。

## 設定

### 執行個體設定

所有執行個體共用同一個 release；每個執行個體各有自己的環境變數檔與 `config.json`。

| 設定                                                      | 執行個體的值                                              |
| --------------------------------------------------------- | --------------------------------------------------------- |
| `TOKEN`, `CLIENT_ID`, `MONGO_URI`, API keys               | 環境變數檔；不需要 `.env`                                 |
| `PLEIADES_BOT`                                            | 該 bot，除非以第一個引數傳入                              |
| `PLEIADES_CONFIG_FILE`                                    | 該 bot 的 `config.json` 絕對路徑                          |
| `PLEIADES_DATA_DIR`, `LOG_DIR`                            | 可寫入狀態目錄中的絕對路徑；兩者都必須設定                |
| `NOTIFY_API_PORT`, `EARTHQUAKE_ALERT_PORT`, `HEALTH_PORT` | 主機分配給該執行個體的連接埠；bot 會忽略 `PORT` 與 `HOST` |

| Bot           | 各 bot 的金鑰                                                                   | 連接埠設定              |
| ------------- | ------------------------------------------------------------------------------- | ----------------------- |
| `nijika`      | `TOKEN`, `CLIENT_ID`, `EARTHQUAKE_ALERT_KEY`, `CWA_API_KEY`                     | `EARTHQUAKE_ALERT_PORT` |
| `tomori`      | `TOKEN`, `CLIENT_ID`, `EARTHQUAKE_ALERT_KEY`, `CWA_API_KEY`                     | `EARTHQUAKE_ALERT_PORT` |
| `konata`      | `TOKEN`, `CLIENT_ID`, `NOTIFY_API_KEY`、[供應商 key](configuration.md#功能區塊) | `NOTIFY_API_PORT`       |
| `msg-archive` | `TOKEN`, `CLIENT_ID`                                                            | `HEALTH_PORT`           |

連接埠只綁定 127.0.0.1，且都會回應 [`/healthz`](#健康檢查)。`nijika` 在啟用 [`/db`](#唯讀-db) 後另需 `MONGO_INSPECT_URI`。只有列在 `archive_runtime.storage.additional_roots` 的 release 外狀態目錄，才會計入 msg-archive 的儲存空間預算。

`MONGO_URI` 以及選用的 log 與等待設定可放在同一個共用環境變數檔。bot 等待 MongoDB 逾時會以 1 結束，因此服務的自動重啟能涵蓋資料庫持續停擺的情況。設定變更後，執行 `systemctl restart pleiades@<bot>`。

### Log

設定 `LOG_DIR` 時，log 只會寫到 `<LOG_DIR>/<bot>/[<guild>/]<date>.log`（JSON Lines），journal 只保留啟動與致命錯誤；`LOG_DIR` 為空值時 log 會送到 journal。

### 註冊 slash command

註冊與執行、部署是分開的。指令必須先列入該執行個體的 `config.json`、重新啟動執行個體，並從擁有相同 `commands` 與 `CLIENT_ID` 的 checkout 執行註冊，才會出現在 Discord。

```bash
npm run register                                     # every bot with config.json and .env
npm run register nijika -- --dry-run                 # preview names and descriptions
npm run register nijika -- --dev-guild <guild_id>    # one test guild, applies at once
npm run register nijika                              # global
```

- bot 名稱不需要 `--`；選項要放在 `--` 之後，否則 npm 會吃掉它們，指令會拒絕執行。它會像 bot 一樣載入並驗證各 bot 的設定；設定了 `PLEIADES_CONFIG_FILE` 時，請指定 bot 名稱。
- **全域註冊會移除每個 guild 中屬於該 guild 的指令。** 加上 `--keep-guild-commands` 可保留它們，或用 `--cleanup-guild-commands` 只做移除。
- 全域變更最多可能需要一小時才會出現。
- 未指定 bot 時，單一 bot 失敗不會中斷其他 bot，但指令會以非零狀態結束並列出失敗者。`--dev-guild` 必須指定 bot。

## 監控

### 健康檢查

`GET http://127.0.0.1:<port>/healthz` 在啟動完成前回 503；之後只要 gateway 保持連線（兩分鐘內的重新連線不算失敗），且 event loop 沒有卡住超過 5 秒，就回 200。轉發 API 與地震警報 API 在各自的連接埠上提供它，msg-archive 則在 `HEALTH_PORT` 上；經過 proxy 的請求不會到達這個端點。

### 當機迴圈與警示

- bot 以非零狀態結束時，systemd 會在 5 秒後重啟，且沒有啟動次數上限，因此當機迴圈永遠不會進入 `failed`。請觀察 journal 與重啟次數：`systemctl show -p NRestarts pleiades@<bot>`。
- 卡住的 bot 仍在執行，只有 `/healthz` 會察覺。請把 LCM 的檢查指向它（用 `http` 檢查取代 `tcp`；msg-archive 需要分配一個連接埠並設為 `HEALTH_PORT`），設定 `threshold: 2`，並新增一個 LCM policy，在 `pleiades` 的 `health.changed`（狀態 `down`、`degraded`）時發出通知。
- 停用的外掛不會讓 bot 變成不健康，但會在每個 debug 頻道發出通知；請依錯誤 log 修正原因後重新啟動。
- Discord 錯誤不會讓排程工作消失。Discord 無法完成的抽獎開獎每 5 分鐘重試一次，只有頻道或抽獎訊息被刪除時才會移除該抽獎；管理投票的等待方式見[伺服器設定](guides/settings.md#管理投票)。

### 每日摘要

konata 會在 `time` 發出維運摘要（[設定](configuration.md#功能區塊)中的 `ops_digest`）：每天一張日報，列出需要處理的事與每個 bot 一行狀態；`weeklyOn` 當天另發一張含可用率與使用量的週報。同一期只會發一次，重新啟動也不會重複。所有涵蓋的 bot 都要設定 `usage.hubGuildId`，健康區塊需要 `LOG_DIR`，konata 在該頻道需要檢視、發文與附加檔案的權限。

啟用連結預覽的 bot 每小時會在 log 記錄各個 embed proxy 的結果。日報會點名被詢問至少 5 次、卻完全沒給出可用結果或有一半詢問沒回應的 proxy；某個平台沒有任何 proxy 可用時，該 bot 會標成失敗。週報則列出每個 proxy 的統計表。被點名的 proxy 請在 `social_link_preview` 中更換。

要立即檢查時，依[一次性工具](tools/migration/one-off/README.md#執行工具)的方式載入 konata 的環境與 `config.json`，並以能讀取 log 目錄的使用者執行：`npm run ops-digest -- [--weekly] [--today <YYYY-MM-DD>]` 會印出 `--today` 前一天（或前一週）的摘要卡，加上 `--post` 會同時發送。手動執行不會留下紀錄，排程的摘要照常發送。

## 選用服務

### 通知轉發

1. 用 `openssl rand -hex 32` 產生金鑰。
2. 在 konata 的環境變數中設定 `NOTIFY_API_PORT=<free port>` 與[金鑰](guides/notification-relay.md#金鑰)；把每個呼叫端的金鑰透過該服務自己的機密儲存區交給它。
3. 在 konata 的 `config.json` 的 `notificationRoutes` 加入 route，並讓 konata 在該頻道檢視、發文與嵌入連結。
4. 重新啟動 konata，確認出現 `notification relay API is listening on 127.0.0.1:<port>`。

輪替金鑰時，兩端都要更換並重新啟動；停用時，移除連接埠後重新啟動。呼叫端要送出的內容見[通知轉發](guides/notification-relay.md)。

### 地震警報

以 Nijika 為例（Tomori 相同，但使用自己的連接埠、金鑰與路徑）：

1. 用 `openssl rand -hex 32` 產生金鑰。
2. 在 bot 的環境變數中設定 `EARTHQUAKE_ALERT_PORT=4000` 與 `EARTHQUAKE_ALERT_KEY=<key>`。也可在 `config.json` 設定 `"earthquake_alert": { "ping_min_local_intensity": "5-" }`；預設門檻為 4。
3. 只把連接埠發布到 tailnet，再用 `tailscale serve status` 檢查：

   ```bash
   sudo tailscale serve --bg --set-path /earthquake/ http://127.0.0.1:4000
   ```

4. 重新啟動 bot，確認出現 `earthquake alert API is listening on 127.0.0.1:4000`。
5. 安裝 [Windows 呼叫端](tools/earthquake-alert/windows/README.md)，使用 URL `https://<server>.<tailnet>.ts.net/earthquake/alerts` 與金鑰，然後按下 app 的測試按鈕：出現 `result=test` 的 log 行，即表示路徑正常且不會發出訊息。
6. 設定 `CWA_API_KEY` 以接收中央氣象署（CWA）地震報告。接著由管理員在 [`/settings`](guides/settings.md#地震通知) 啟用各個 feed 並選擇頻道。

停用時，移除連接埠、重新啟動，並執行 `sudo tailscale serve --set-path /earthquake/ off`。

### 唯讀 `/db`

1. 以 MongoDB 管理員身分建立只有 `readAnyDatabase` 的使用者：

   ```javascript
   use admin
   db.createUser({ user: 'inspector', pwd: passwordPrompt(), roles: [{ role: 'readAnyDatabase', db: 'admin' }] })
   ```

2. 在 nijika 的環境變數中設定 `MONGO_INSPECT_URI`：格式與 `MONGO_URI` 相同，帶入 `inspector` 的帳密並加上 `?authSource=admin`。
3. 把 `db` 加入 nijika 的 `commands`，重新啟動並註冊指令。

只要帳號具備任何寫入權限，啟動時就會被拒絕。`/db` 會向 bot 管理員顯示每個 guild 資料庫（包含訊息內容），並記錄每次讀取，但不記錄結果。

## 復原

### 資料庫復原

- MongoDB 的暫時性故障會每隔 `MONGO_RECOVERY_INTERVAL_MS` 重試；恢復後的 guild 會自動取回 repository 與排程工作，不需重新啟動。
- 連線被拒：恢復 MongoDB 或其網路路由。驗證失敗或其他持續性故障：修正原因後重新啟動 bot。
- 資料遺失或損毀：還原一份 LCM 備份組（見下節）。

### 備份

LCM 對 `pleiades` resource 的備份 policy 會以 `mongodump --gzip` 備份所有資料庫及使用者與角色，再加上狀態目錄的 `data`，並附 SHA-256 manifest。實際還原使用 `lcm resource action pleiades restore --backup-id <id>`：它會停止 bot、保留一份 `pre-restore` 備份組，再重新啟動 bot。只有在需要找回 MongoDB 帳號時才加上 `--restore-users --confirm pleiades`。

每季，以及升級 MongoDB 或 schema 之後，執行一次還原演練，不動到正式環境：

1. 執行 `lcm get backups pleiades`，挑選最新一份可還原的備份組；`lcm resource action pleiades restore --backup-id <id> --dry-run` 會顯示還原計畫。
2. 以 root 把該備份組的 `*-mongodb.archive` 與 `manifest.json` 複製到暫存目錄，並用 `sha256sum` 與 manifest 比對。
3. 用與正式環境相同版本的 MongoDB 啟動一個臨時的 `mongod --dbpath <empty dir> --port 27099`，執行 `mongorestore --gzip --archive=<file> --port 27099`，再比對幾個 guild 資料庫的 collection 筆數與正式環境。
4. `tar -tf <set>/*-files.tar | head` 必須列出附件封存。
5. 停止臨時伺服器、刪除暫存目錄，並記錄日期與備份組。

### 從頭重建

主機遺失時，依下列順序還原（bot 會等待 MongoDB）：

1. 準備一台裝有 MongoDB 與 LCM 的 Linux 主機，並加入 tailnet。
2. 從最新的 LCM 備份組或[遷移工具](tools/migration/README.md)匯出檔還原 MongoDB 資料，包含 MongoDB 使用者。
3. 重建[存放位置](#存放位置)列出的設定與機密。
4. 授予 LCM `fonts` 輸入，套用 [LCM 文件](#lcm-文件)並部署 `main`；檢查每個執行個體的 journal。
5. 在擁有相同 `config.json` 檔案的 checkout 執行 `npm run register`。
6. 重新建立 `tailscale serve` 路徑，並讓 Windows 呼叫端指向新主機。

備份中沒有的資料（例如已刪除的附件）無法從 Discord 取回。

## 參考部署

正式主機的選擇；其他部署可以不同。

### 執行個體與連接埠

LCM 執行 nijika、tomori、konata 與 msg-archive；gopher 不部署。Nijika 與 Tomori 在 4000 與 4001 提供地震警報 API，konata 在 4100 提供通知轉發，msg-archive 只在 4101 提供 `/healthz`。

### 備份排程

| 項目    | 設定                                                                            |
| ------- | ------------------------------------------------------------------------------- |
| Policy  | `pleiades-backup`                                                               |
| 排程    | 每天 03:30（Asia/Taipei）；失敗最多重試 3 次，間隔 1～10 分鐘；錯過時補跑一次   |
| 保留    | 最近 7 天與 4 週中，每天、每週最新的一份                                        |
| 位置    | 主機上的 `/var/backups/lcm-services/pleiades/<id>/`，僅 root 可讀               |
| 警示    | 備份失敗時通知 LCM 的 `discord` 目標                                            |
| MongoDB | `mongodb-pleiades` 服務；還原演練用的執行檔在 `/opt/pleiades-mongo/runtime/bin` |

### 存放位置

值絕不放在 repository。

| 項目                                  | 位置                                                                             |
| ------------------------------------- | -------------------------------------------------------------------------------- |
| 共用環境變數（`MONGO_URI`、log 設定） | `/etc/pleiades/env`                                                              |
| 各 bot 的 token、API key、連接埠      | `/etc/pleiades/<bot>.env`；token 可在 Discord developer portal 重新產生          |
| Bot `config.json`                     | `/etc/pleiades/<bot>.json`                                                       |
| LLM 與 CWA API key                    | 各供應商的 console 與 opendata.cwa.gov.tw                                        |
| `EARTHQUAKE_ALERT_KEY`（呼叫端副本）  | Windows 呼叫端指令碼旁的金鑰檔                                                   |
| `NOTIFY_API_KEY`（呼叫端副本）        | 呼叫端服務自己的機密儲存區                                                       |
| MongoDB 使用者與 `/db` inspector 密碼 | MongoDB 本身（以 `--restore-users` 還原）；MongoDB 設定在 `/etc/pleiades-mongo/` |
| Bot 狀態（附件封存、頭像、log）       | `/var/lib/pleiades`；頭像圖片不在 Git 中，請自行保留副本                         |
| 資料庫備份                            | LCM 備份組（`lcm get backups pleiades`）                                         |

### 已知缺口

- 沒有異地備份：主機遺失就會失去所有備份組。
- 沒有 heartbeat 檢查確認備份仍在執行。
- 沒有 LCM policy 在健康狀態變成 `down` 或 `degraded` 時發出通知。
- 沒有重啟上限：LCM 的 unit 範本不支援。
