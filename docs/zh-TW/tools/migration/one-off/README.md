[English](../../../../../tools/migration/one-off/README.md) | 繁體中文

# 一次性遷移

一次性搬移資料的小工具。每個工具都會先以 dry run 列出計畫；同一行指令加上 `--apply` 才會寫入，重複執行也不會再改動。設定類工具的寫入方式與面板儲存相同：檢查 revision，並以 bot 的 ID 記錄稽核項目。執行中的 bot 要重新啟動後才會看到設定變更。

## 執行工具

請在裝有開發用相依套件的 checkout 中，以能讀取 bot 環境與設定的帳號執行。bot 旁沒有 `.env` 時，先載入要遷移的那個 bot 的部署檔案：

```bash
set -a; . /etc/pleiades/env; . /etc/pleiades/nijika.env; set +a
export PLEIADES_CONFIG_FILE=/etc/pleiades/nijika/config.json
```

## Nijika 地震通知路由

`nijika-earthquake.ts` 會把 Nijika `config.json` 中每個伺服器的 `guilds.<id>.channels.earthquake` 與 `guilds.<id>.roles.earthquake` 複製到該伺服器的地震通知設定，並開啟該執行個體有執行的來源（`EARTHQUAKE_ALERT_PORT`、`CWA_API_KEY`）。設定中已指定頻道的伺服器會保留原本的頻道。

```bash
node scripts/runtime.mjs exec ts-node tools/migration/one-off/nijika-earthquake.ts [--config <file>]
```

它需要仍含有上述 key 的 `config.json`。工具讀取檔案時不會依 bot 的 schema 檢查，但 bot 會拒絕 `guilds.<id>.roles`：含有 `roles` 的檔案是舊版 `config.json` 的備份，要以 `--config` 指定；目前版本的檔案只會帶出頻道。沒有已儲存設定的伺服器會列在報告中；請先啟動 Nijika 一次，再重新執行工具。完成後，請從每個 `guilds.<id>` 項目移除 `roles` 與 `channels.earthquake`。

## 匯入角色

`import-personas.ts` 會把 `identity.json`（`[{ "name", "color_role", "avatar_file" }]`）中的角色與圖片，匯入單一伺服器 `/settings` 的換頭像角色。請先把兩者複製到資料目錄（圖片預設在 `<data>/avatars/`）。顏色身分組名稱會以 bot 的 token 透過 Discord REST API 查詢：找不到同名身分組時，該角色會以無顏色匯入；有多個同名身分組時，工具會停止。伺服器已有同名角色時會保留原本的設定。請以 bot 的服務帳號執行（讓工具存入的圖片屬於 bot），並使用已部署的版本，且要在 bot 把已儲存的設定升級到其 schema 版本之後，完成後重新啟動 bot：

```bash
node scripts/runtime.mjs exec ts-node tools/migration/one-off/import-personas.ts \
  --bot nijika --guild <guild ID> --identity <data>/identity.json [--avatars <dir>]
```

## 匯入使用量歷史

`usage-backfill.ts` 會從 bot 的 log 檔（`<LOG_DIR>/<client ID>/<guild ID>/*.log`）統計每天的互動次數，寫入各 guild 的 `usage_daily` 並標記 `source: backfill`，讓使用量歷史也涵蓋即時記錄開始之前的日期。較舊的 log 只記 `/<指令>`（沒有子指令）；情境選單會記成 `ctx:<名稱>`。日期依 `--time-zone` 切分（預設 `Asia/Taipei`）。不讀取也不寫入任何成員資料。請以能讀取 log 目錄的帳號，對已經在記錄使用量的部署執行：

```bash
node scripts/runtime.mjs exec ts-node tools/migration/one-off/usage-backfill.ts \
  --bot nijika [--log-dir <dir>] [--from 2026-10-08] [--to <day>]
```

dry run 不會連線資料庫，會列出每個 guild 的日期、互動總數與前幾名功能，最後列出總計與略過的行數。加上 `--apply` 時，匯入的次數只會調高已儲存的次數；bot 已即時記錄的日期會整天略過並列在報告中。沒有指定 `--log-dir` 時，`LOG_DIR` 取自已載入的環境。

## 回覆類型

[`reply-type.ts`](../../../../../tools/migration/reply-type.ts) 會把各伺服器資料庫中以 `[*]` 關鍵字儲存的自動回覆轉成隨機回覆，MongoDB URI 取自 bot 的 `.env` 檔：

```bash
node scripts/runtime.mjs exec ts-node tools/migration/reply-type.ts --mongo-env <bot .env> [--apply]
```
