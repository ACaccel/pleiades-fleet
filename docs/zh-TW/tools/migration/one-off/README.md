[English](../../../../../tools/migration/one-off/README.md) | 繁體中文

# 一次性遷移

一次性搬移資料的小工具。每個工具都會先列出計畫，沒有加 `--apply` 就不做任何變更，重複執行也不會再改動。設定類工具會把資料搬進伺服器的 `/settings`，供不再讀取舊位置的 release 使用；寫入方式與面板儲存相同：檢查 revision，並以 bot 的 ID 記錄稽核項目。執行中的 bot 要重新啟動後才會看到設定變更。

## 執行工具

請在裝有開發用相依套件的 checkout 中，以能讀取 bot 環境與設定的帳號執行。bot 旁沒有 `.env` 時，先載入部署環境：

```bash
set -a; . /etc/pleiades/env; . /etc/pleiades/nijika.env; set +a
export PLEIADES_CONFIG_FILE=/etc/pleiades/nijika.json
```

請把路徑換成該實例自己的檔案。接著先執行 dry run 並閱讀報告，再於同一行指令後加上 `--apply` 重新執行。

## Nijika 地震通知路由

`nijika-earthquake.ts` 會把 Nijika `config.json` 中每個伺服器的 `guilds.<id>.channels.earthquake` 與 `guilds.<id>.roles.earthquake` 複製到該伺服器的地震通知設定，並開啟該實例有執行的來源（`EARTHQUAKE_ALERT_PORT`、`CWA_API_KEY`）。設定中已指定頻道的伺服器會保留原本的頻道。請在部署移除這些 key 的 release 之前執行：

```bash
node scripts/runtime.mjs exec ts-node tools/migration/one-off/nijika-earthquake.ts
```

`--config <file>` 可改讀其他 `config.json`。沒有已儲存設定的伺服器會列在報告中；請先啟動 Nijika 一次，再重新執行工具。完成後，請從每個 `guilds.<id>` 項目移除 `roles` 與 `channels.earthquake`，因為新的 release 會拒絕 `roles`。

## 匯入角色

`import-personas.ts` 會把已移除的 `identity.json`（`[{ "name", "color_role", "avatar_file" }]`）中的角色與圖片，匯入單一伺服器 `/settings` 的換頭像角色。請先把 `identity.json` 與圖片複製到資料目錄（預設的圖片資料夾是 `<data>/avatars/`）。顏色身分組名稱會以 bot 的 token 透過 Discord REST API 查詢：找不到同名身分組時，該角色會以無顏色匯入；有多個同名身分組時，工具會停止。伺服器已有同名角色時會保留原本的設定。請在部署後、以 bot 的服務帳號執行，讓工具存入的圖片屬於 bot，完成後重新啟動 bot：

```bash
node scripts/runtime.mjs exec ts-node tools/migration/one-off/import-personas.ts \
  --bot nijika --guild <guild ID> --identity <data>/identity.json [--avatars <dir>]
```

## 匯入使用量歷史

`usage-backfill.ts` 會從 bot 的 log 檔（`<LOG_DIR>/<client ID>/<guild ID>/*.log`）統計每天的互動次數，寫入各 guild 的 `usage_daily` 並標記 `source: backfill`，讓使用量歷史早於開始記錄的日期。較舊的 log 只記 `/<指令>`（沒有子指令）；右鍵選單會記成 `ctx:<名稱>`。日期依 `--time-zone` 切分（預設 `Asia/Taipei`）。不讀取也不寫入任何成員資料。請在部署使用量記錄後，以能讀取 log 目錄的帳號執行：

```bash
node scripts/runtime.mjs exec ts-node tools/migration/one-off/usage-backfill.ts \
  --bot nijika [--log-dir <dir>] [--from 2026-10-08] [--to <day>]
```

dry run 不會連線資料庫，會逐一列出每個 guild 的日期範圍、互動總數與前幾名功能，最後列出總計與略過的行數。加上 `--apply` 時，匯入的次數只會調高已儲存的次數；bot 已即時記錄的日期會整天略過並列在報告中。沒有指定 `--log-dir` 時，`LOG_DIR` 取自已載入的環境。
