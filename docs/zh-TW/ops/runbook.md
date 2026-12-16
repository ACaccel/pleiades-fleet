[English](../../ops/runbook.md) | 繁體中文

# Runbook

日常維運工作、復原，以及重建部署環境。release 的建置與執行見[部署](deploy.md)；
主機搬遷見[遷移 runbook](../tools/migration/README.md)。

## 部署前 smoke 測試

需要真實的 bot `.env` 與網路連線：

```bash
npm run smoke                     # nijika by default
npm run smoke -- --bot konata
SMOKE_TIMEOUT_MS=60000 npm run smoke -- --bot tomori
```

它會驗證環境、用設定好的憑證 ping MongoDB，並登入 Discord。每個步驟逾時為 30 秒；
失敗時會指出是哪個步驟並以 1 結束。它不會測試指令、plugin 或 HTTP route。

## 資料庫復原

- MongoDB 的暫時性故障會每隔 `MONGO_RECOVERY_INTERVAL_MS` 重試；恢復後的 guild
  會自動取回 repository 與排程工作，不需重新啟動。
- 連線被拒：恢復 MongoDB 或其網路路由。驗證失敗或其他持續性故障：修正原因後重新啟動 bot。
- 資料遺失或損毀：還原一份 [LCM](https://github.com/ACaccel/LCM)（另一個獨立專案，負責部署與維運）的備份；見[備份](#備份)。

## 當機迴圈與警示

- log 是 `LOG_DIR` 底下的檔案（見[部署](deploy.md#執行個體設定)）；journal 只有啟動與致命錯誤。
- bot 以非零狀態結束時，systemd 會在 5 秒後重啟，且沒有啟動次數上限，因此當機迴圈永遠不會進入
  `failed`。可用 `systemctl show -p NRestarts pleiades@<bot>` 與 journal 觀察。
- 卡住的 bot 仍在執行，只有 [`/healthz`](deploy.md#健康檢查與警示) 會察覺。請把 LCM 的檢查指向它
  （用 `http` 檢查取代 `tcp`；msg-archive 需要分配一個 port 並設為 `HEALTH_PORT`），並設定 `threshold: 2`。
- 健康狀態變成 `down` 時 LCM 不會發出警示；請新增一個 policy，在 `pleiades` 的 `health.changed`
  （狀態 `down`、`degraded`）時發出通知；等 LCM 的 unit 範本支援後再加上重啟上限。
- 停用的外掛不會讓 bot 變成不健康，但會在每個 debug 頻道發出通知；請依錯誤 log 修正原因後重新啟動。

## 通知轉發

1. 用 `openssl rand -hex 32` 產生金鑰。
2. 在 konata 的環境變數中設定 `NOTIFY_API_PORT=<free port>` 與[金鑰](../guides/notification-relay.md#金鑰)；
   把每個呼叫端的金鑰透過該服務自己的 secret store 交給它。
3. 在 konata 的 `config.json` 的 `notificationRoutes` 加入 route，並讓 konata
   在該頻道檢視、發文與嵌入連結。
4. 重新啟動 konata，確認出現 `notification relay API is listening on 127.0.0.1:<port>`。

輪替金鑰時，兩端都要更換並重新啟動；停用時，移除 port 後重新啟動。呼叫端要送出的內容見[送出通知](../guides/notification-relay.md)。

## 每日摘要

konata 會在 `time` 發出營運摘要（[設定](../configuration.md#功能區塊)中的 `ops_digest`）：每天一張日報，`weeklyOn` 當天另發一張週報。同一期只會發一次，重新啟動也不會重複；konata 在發送時間停機時，會在當天下次啟動時補發，發送失敗則每隔 15 分鐘重試，最多兩次。所有涵蓋的 bot 都要設定 `usage.hubGuildId`，運行區塊需要 `LOG_DIR`，konata 在該頻道需要檢視、發文與附加檔案的權限。bot 以個性代號（`nijika`、`tomori`、`konata`）顯示並依此排序；舊版寫入的項目在該 bot 重新啟動前會顯示 Discord 使用者名稱。日報只列出需要處理的事，每件一行：異常重啟與當地時間、停用的 plugin、附追蹤碼的互動失敗、error 等級的 log 與主要元件（互動失敗不重複計算）、整天讀不到的動態追蹤帳號、讀不到的使用量，以及停止回報的 bot。下方每個 bot 各一行：狀態標記、互動次數與前一日的變化、該 bot 各 guild 合計的不重複使用者（從 log 匯入的日子顯示 `—`）、該 bot 有活動的 guild 佔其全部的比例，以及 error 等級的 log 數；沒有記錄使用量的 bot 只顯示錯誤數。週報另外加上可用率、明顯可行時附上下一步、以圖片呈現的運行表與使用量表（使用量表依 bot 分段：先列該 bot 合計，再列其 guild）（圖片的替代文字有相同數字，圖片無法繪製時改以文字發出）、最多三則重點，以及沒有活動的 guild。

要立即檢查時，依[一次性工具](../tools/migration/one-off/README.md#執行工具)的方式載入 konata 的環境與 `config.json`，並以能讀取 log 目錄的使用者執行：`npm run ops-digest -- [--weekly] [--today <YYYY-MM-DD>]` 會印出 `--today` 前一天（或前一週）的摘要卡，加上 `--post` 會同時發送。手動執行不會留下紀錄，排程的摘要照常發送。

## 地震警報

以 Nijika 為例（Tomori 相同，但使用自己的 port、金鑰與路徑）：

1. 用 `openssl rand -hex 32` 產生金鑰。
2. 在 bot 的環境變數中設定 `EARTHQUAKE_ALERT_PORT=4000` 與 `EARTHQUAKE_ALERT_KEY=<key>`。
   也可在 `config.json` 設定 `"earthquake_alert": { "ping_min_local_intensity": "5-" }`；
   預設門檻為 4。
3. 只把 port 發布到 tailnet，再用 `tailscale serve status` 檢查：

   ```bash
   sudo tailscale serve --bg --set-path /earthquake/ http://127.0.0.1:4000
   ```

4. 重新啟動 bot，確認出現 `earthquake alert API is listening on 127.0.0.1:4000`。
5. 安裝 [Windows 呼叫端](../tools/earthquake-alert/windows/README.md)，
   使用 URL `https://<server>.<tailnet>.ts.net/earthquake/alerts` 與金鑰，然後按下 app 的測試按鈕：
   出現 `result=test` 的 log 行，即表示路徑正常且不會發出訊息。
6. 設定 `CWA_API_KEY` 以接收 CWA 報告。在 Tomori 上，管理者接著要在 `/settings`
   啟用各個 feed 並選擇頻道；兩者預設皆為關閉。

停用時，移除 port、重新啟動，並執行 `sudo tailscale serve --set-path /earthquake/ off`。

## 唯讀 `/db`

1. 以 MongoDB 管理員身分建立只有 `readAnyDatabase` 的使用者：

   ```javascript
   use admin
   db.createUser({ user: 'inspector', pwd: passwordPrompt(), roles: [{ role: 'readAnyDatabase', db: 'admin' }] })
   ```

2. 在 nijika 的環境變數中設定
   `MONGO_INSPECT_URI=mongodb://inspector:<password>@127.0.0.1:27017/?authSource=admin`。
3. 把 `db` 加入 nijika 的 `commands`，重新啟動並註冊指令。

只要帳號具備任何寫入權限，啟動時就會被拒絕。`/db` 會向 bot 管理員顯示每個
guild 資料庫（包含訊息內容），並記錄每次讀取，但不記錄結果。

## 備份

LCM 的 `pleiades-backup` policy 負責備份 `pleiades` resource：

| 項目 | 設定                                                                                 |
| ---- | ------------------------------------------------------------------------------------ |
| 排程 | 每天 03:30（Asia/Taipei）；失敗最多重試 3 次，間隔 1～10 分鐘；錯過時補跑一次        |
| 內容 | 以 `mongodump --gzip` 備份所有資料庫及使用者與角色；狀態目錄的 `data`                |
| 保留 | 最近 7 天與 4 週中，每天、每週最新的一份                                             |
| 位置 | 本機的 `/var/backups/lcm-services/pleiades/<id>/`，僅 root 可讀，附 SHA-256 manifest |
| 警示 | 備份失敗時通知 LCM 的 `discord` 目標；沒有設定 heartbeat 檢查                        |

目前沒有異地備份，主機遺失就會失去所有備份。請每天把最新一份複製到其他機器
（例如用 root 的 timer 對 `/var/backups/lcm-services/pleiades` 執行 `restic` 或 `rsync`）。

### 還原演練

每季，以及升級 MongoDB 或 schema 之後執行一次，不動到正式環境：

1. 執行 `lcm get backups pleiades`，挑選最新一份可還原的備份；
   `lcm resource action pleiades restore --backup-id <id> --dry-run` 會顯示還原計畫。
2. 以 root 把該備份的 `*-mongodb.archive` 與 `manifest.json` 複製到暫存目錄，並用
   `sha256sum` 與 manifest 比對。
3. 用 `/opt/pleiades-mongo/runtime/bin` 啟動一個臨時的 `mongod --dbpath <空目錄> --port 27099`，執行
   `mongorestore --gzip --archive=<file> --port 27099`，再比對幾個伺服器資料庫的 collection 筆數與正式環境。
4. `tar -tf <set>/*-files.tar | head` 必須列出附件封存。
5. 停止臨時伺服器、刪除暫存目錄，並記錄日期與備份 ID。

實際還原使用 `lcm resource action pleiades restore --backup-id <id>`：它會停止 bot、保留一份
`pre-restore` 備份，再重新啟動 bot。只有在需要找回 MongoDB 帳號時才加上
`--restore-users --confirm pleiades`。

## 相依套件 override

- `undici`：每次升級 discord.js 時重新檢查這個安全性 override，待上游包含修正後移除。它也是直接相依套件（HTTP client 的位址防護），兩處版本範圍須保持一致，否則 npm 會拒絕安裝。

新增 override 前先執行 `npm explain <package>`。

## 從頭重建

主機遺失時使用。步驟：

1. 準備一台裝有 MongoDB（`mongodb-pleiades` 服務）與 LCM 的 Linux 主機，並加入 tailnet。
2. 從最新的 LCM 備份組或[遷移工具](../tools/migration/README.md)匯出檔還原
   MongoDB 資料，包含 MongoDB 使用者。
3. 重建下列設定與 secret。
4. 授予 LCM `fonts` 輸入，套用 [LCM 文件](deploy.md#lcm-文件)並部署 `main`；
   檢查每個執行個體的 journal。
5. 在擁有相同 `config.json` 檔案的 checkout 執行 `npm run register`。
6. 重新建立 `tailscale serve` 路徑，並讓 Windows 呼叫端指向新主機。

各 secret 與設定的存放位置（值絕不放在 repository）：

| 項目                                  | 位置                                                                             |
| ------------------------------------- | -------------------------------------------------------------------------------- |
| 共用環境變數（`MONGO_URI`、logging）  | 主機上的 `/etc/pleiades/env`                                                     |
| 各 bot 的 token、API key、port        | `/etc/pleiades/<bot>.env`；token 可在 Discord developer portal 重新產生          |
| Bot `config.json`                     | `/etc/pleiades/<bot>/config.json`                                                |
| LLM 與 CWA API key                    | 各供應商的 console 與 opendata.cwa.gov.tw                                        |
| `EARTHQUAKE_ALERT_KEY`（呼叫端副本）  | Windows 呼叫端腳本旁的金鑰檔                                                     |
| `NOTIFY_API_KEY`（呼叫端副本）        | 呼叫端服務自己的 secret store                                                    |
| MongoDB 使用者與 `/db` inspector 密碼 | MongoDB 本身（以 `--restore-users` 還原）；MongoDB 設定在 `/etc/pleiades-mongo/` |
| Bot 狀態（附件封存、頭像、log）       | `/var/lib/pleiades`；頭像圖片不在 Git 中，請自行保留副本                         |
| 資料庫備份                            | LCM 備份組（`lcm get backups pleiades`）                                         |

還原順序：先 MongoDB（bot 會等待它），再來是設定，最後部署。
備份中沒有的資料（例如已刪除的附件）無法從 Discord 取回。
