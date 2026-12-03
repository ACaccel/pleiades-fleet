[English](upgrading.md) | 繁體中文

# 升級說明

自 v1.2.0 以來，需要維運人員動手處理或影響 rollback 的變更。v1.2.0 及更早版本的說明請見此檔案的 Git 歷史。

## 設定與指令

- **`/announce`** 需要在 Tomori 與 Nijika 的 `commands` 列出 `announce`；**`/thread voteban`** 需要啟用 `thread_moderation` 並列出 `thread`。
- **訂閱。** 在 `social_feed.platforms` 中啟用各平台（`bahamut`、`youtube`）；省略的區塊維持關閉。`/feed` 的選項現在是 `platform`、`target` 與 `channel`；過濾條件移到私人編輯器。已儲存的訂閱與 cursor 不需遷移。
- **訂閱關鍵字**是布林運算式。已儲存的關鍵字若含有完整單字的 `and`/`or`/`not`、`&`、`|`、開頭的 `!` 或成對括號，現在會被解析為運算式；請用引號儲存以維持字面比對。
- **E-Hentai 閱讀器。** `social_link_preview.providers` 清單必須包含 `ehentai`。
- **`config.json` 會整份驗證。** 啟動（以及 `bin/start.cjs --check`）會拒絕未知的 key、放在不支援該區塊之 bot 上的區塊（見[參考文件](reference/config.md)）、不支援的 `language`、未知的 `timeZone`，以及格式錯誤的 `level_roles`；這些過去會被忽略或只記 log。部署前請對每個實例執行 `--check`。
- **`npm run register` 的選項要放在 `--` 之後**（`npm run register -- -t nijika`）；被 npm 吃掉選項時指令會拒絕執行。它會像 bot 一樣驗證設定，並在搭配 `-t` 時採用 `PLEIADES_CONFIG_FILE`。
- **MongoDB client。** 每個 bot 改為開一個 client，並在其上選用各 guild 的資料庫，不再每個 guild 各開一條連線；連線池上限由 `MONGO_MAX_POOL_SIZE`（預設 50）控制。`MONGO_URI` 不可指定資料庫：路徑不是 `/` 的 URI 會讓啟動失敗。
- **防洪限制**（選用，皆有預設值）：Gopher 的 `llm_auto_reply` 新增 `forcedCooldownSeconds`（10）與 `maxConcurrent`（2）；Nijika 與 Tomori 的 `auto_reply` 新增 `/reply add` 用的 `maxRepliesPerMember`（50）與 `maxRepliesPerGuild`（1000）。已超過上限的既有項目會保留，只是不能再新增。
- **回覆類型（不相容變更）。** `/reply add` 改用 `type`（關鍵字或隨機）取代 `[*]` 關鍵字；`/reply list` 改為可篩選、翻頁與刪除的私人面板，取代 `/reply delete`。請重新註冊 Tomori 與 Nijika，再以各 bot 的 `.env` 執行一次 [`reply-type.ts`](../tools/migration/README.zh-TW.md#一次性回覆類型)（先試跑，再加 `--apply`）；執行前隨機插話不會出現。Rollback 後已轉換的項目不會出現，關鍵字回覆照常運作。
- **成員與身分組選擇器（不相容變更）。** 移除 `/role panel roles`、`/activity rollcall users` 與 `/thread ban|allow users`：各指令改為只填一個 `role`／`user`，不填時開啟含身分組或成員選單的表單。請重新註冊 Tomori 與 Nijika。
- **Nijika 的地震通知改由 `/settings` 設定**，與 Tomori 相同。部署前先執行[一次性工具](../tools/migration/one-off/README.zh-TW.md#nijika-地震通知路由)（先 dry run，再加 `--apply`），再從 Nijika 的 `config.json` 刪除 `channels.earthquake`，並從每個 bot 的 `config.json` 刪除 `guilds.<id>.roles`（現在會被拒絕）。請保留副本：rollback 時需要把這些 key 加回去。
- **指令重新分組（不相容變更）。** 依下表更新每份 `config.json` 的 `commands`（未知名稱會讓啟動失敗），再重新註冊每個 bot（`npm run register`），Discord 上的舊名稱就會消失，指令說明也會依成員的用戶端語言顯示英文或繁體中文；已儲存的設定沿用原本的 key。`/giveaway delete` 與 `/role temp delete` 改名為 `cancel`，後者改為從有效的臨時身分組自動完成清單選擇；沒有有效 `level_roles` 時不提供 `/level sync`，`/thread manager list` 移除了 `page` 選項。

| 原本                          | 改為                           | `commands` 項目 |
| ----------------------------- | ------------------------------ | --------------- |
| `/gay`、`/give_score`         | `/fun gay`、`/fun score`       | `fun`           |
| `/level_detail`、`/role sync` | `/level detail`、`/level sync` | `level`         |
| `/ban_user`                   | `/vote timeout`                | `vote`          |
| `/roll_call`                  | `/activity rollcall`           | `activity`      |
| `/random_restaurant`          | 已移除；請刪除其區塊           | 無              |

## 伺服器設定 schema

Tomori 與 Nijika 讀取版本 11，並在第一次讀取時升級版本 10 的記錄；更舊的記錄會被拒絕（移除早期升級步驟時，正式環境的記錄都已是版本 10；版本 5～9 的說明見此檔案的 Git 歷史）。

| 版本 | 新增                                                            |
| ---- | --------------------------------------------------------------- |
| 10   | `ehentai` 預覽供應商，僅新增一次；管理員可將其移除              |
| 11   | 空的角色清單、關閉的伺服器資料輪換、開啟的 `change_avatar` 開關 |

**Rollback：** 較早的 release 會拒絕較新的設定記錄，因此伺服器設定將無法載入，直到換回本版本，或從升級前的備份還原資料庫。請先關閉伺服器資料輪換，否則伺服器會停留在最後輪換到的名稱與圖示。

## 行為變更

- **`/vote timeout`**（原 `/ban_user`）改用是／否按鈕；當禁言無法套用到目標時，會改為封鎖其訊息，封鎖訊息需要管理訊息權限。投票與處罰都會儲存，重新啟動後仍保留。rollback 之前請讓進行中的投票結束：較早的 release 無法判定按鈕投票。
- **移除舊版相容。** `vote` 需要伺服器設定（Tomori、Nijika），在其他 bot 列出會讓啟動失敗；`guilds.<id>.roles.ban_user` 不再使用。缺少封鎖時長的已儲存討論串投票會被拒絕，不再以 24 小時處理。編輯在提及訊息出現前發布的公告時，不再保留其身分組提及。回覆卡片格式之前的問題回報私訊時，不再依 `#<編號>` 轉送。`config.json` 不再為 `/settings` 帶入初始值，因此可以刪除各 bot 控制資料庫（以其 client ID 命名）中的 `guildsettingsmigrations` collection。
- **私下拒絕。** `/vote timeout`、`/reply add`、`/role panel`、`/level detail` 與貼圖選單的拒絕訊息只有發起者看得到；公開的只有結果本身。
- **暫時身分組領取訊息**改為卡片，顯示建立者、到期時間與即時領取人數；舊的領取訊息照常運作，並在下次有人領取或到期時轉換。
- **討論串投票封鎖**現在會到期；先前投票通過的封鎖會持續到 `/thread allow`。
- **討論串認領**改交給各伺服器的管理員或所列的審核者，不再交給 bot 管理員；較早 release 送給 bot 管理員的請求也一樣。
- **抽獎**使用參加按鈕；🎉 表情符號不再計為參加。Discord 無法確認參加者時，抽獎會延後五分鐘再試。
- **`/change_avatar`** 只更換 bot 在使用伺服器中的頭像與暱稱，角色由各伺服器管理員在 `/settings` 上傳。所有成員都能使用，受娛樂開關與每個伺服器的冷卻時間（預設 10 分鐘）限制。`identity.json` 已移除：部署後請重新註冊 bot（`npm run register -- -t <bot>`），用[一次性工具](../tools/migration/one-off/README.zh-TW.md#匯入角色)匯入舊的角色，再重新啟動 bot。
- **伺服器名稱與圖示輪換**（Tomori、Nijika）是 `/settings` 新增的區段，預設關閉。它需要 bot 具備「管理伺服器」權限，並把狀態與原本的圖示存放在 `<data>/guild-profiles/`。同一個伺服器只讓一個 bot 輪換。
- **Gopher** 的回答改為「回覆」觸發訊息，且不會提及對方。在它的 `commands` 加入 `menu_delete_msg` 並執行 `npm run register -- -t gopher`，觸發訊息的作者就能刪除該回答。
- **檔案僅限擁有者存取。** 資料與 log 檔以 `0700`/`0600` 建立。部署後請以服務帳號對 `PLEIADES_DATA_DIR` 與 `LOG_DIR` 執行一次 `chmod -R go-rwx`；以其他帳號讀取 log 的程式需加入服務帳號的群組。
- **封存擁有權。** 主機重新開機後，或舊的 process ID 被重複使用時，msg-archive 會把前一個擁有者視為已停止，不再拒絕啟動。
- **連結預覽**在每一次抓取跳轉都會檢查解析後的位址；解析到私有位址的主機現在會失敗。
- **AI temperature。** Claude 模型不再套用成員設定的 temperature（Anthropic SDK 使用的 API 版本對所有模型都拒絕此參數）；OpenAI 只對 gpt-4、gpt-3.5 與 chatgpt-4o 系列套用。`/ai status` 會標示未使用。每次供應商請求 60 秒逾時，並重試一次。
- **對外 HTTP** 改用 Node 內建的 `fetch`，不再使用 axios：每個請求只有一個期限，並涵蓋回應內容的讀取；不再套用 `HTTP_PROXY`/`HTTPS_PROXY`；沒有自訂 User-Agent 的請求會送出 `node`。
- **健康檢查端點。** bot 會在 API port 上回應 `GET /healthz`；msg-archive 分配到 port 後則在 `HEALTH_PORT` 上回應。請把 LCM 的檢查指向它（見 [runbook](ops/runbook.zh-TW.md#當機迴圈與警示)）。啟動時被停用的外掛現在會在每個 debug 頻道發出通知。
- **相依套件。** 以 Dependabot 取代 Renovate；`.env` 改由 Node 內建解析器讀取（程序中已設定的變數優先）。

## 執行環境

`.nvmrc` 在 `.runtime/` 下固定使用官方 Node.js 24.22.1 與 npm 10.9.2。請執行一次 `bash scripts/setup-env.sh`。部署改用 [LCM release](ops/deploy.zh-TW.md)，不再使用 checkout。

- **編譯後的 release。** `npm run build:release` 會對 `src/` 做型別檢查並編譯到 `.release/dist/`，launcher 改執行這份 JavaScript（載入約 1 秒、200 MB，原本約 6 秒、660 MB）。`ts-node`、`typescript` 與 `tsconfig-paths` 只剩開發用相依套件。`npm run build:check` 取代 `typecheck:emit`，且不再寫出 `dist/`；請刪除 checkout 中殘留的 `dist/`。
- **字型不再需要 Conda。** Setup 會把圖表字型下載到 `.fonts/`，不再需要 Conda（`CONDA_EXE` 與 `PLEIADES_CONDA_PREFIX` 不再使用）。請重新執行 setup，再刪除 `.conda-fonts/`。Setup 也會移除先前為其他版本安裝在 `.runtime/` 的 runtime。LCM 的 `fonts` 輸入不變。
