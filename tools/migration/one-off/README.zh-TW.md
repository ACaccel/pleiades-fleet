[English](README.md) | 繁體中文

# 一次性設定遷移

把資料一次搬進伺服器 `/settings` 的小工具，供不再讀取舊位置的 release 使用。每個工具都會先列出計畫，沒有加 `--apply` 就不做任何變更，重複執行也不會再改動。寫入方式與面板儲存相同：檢查 revision，並以 bot 的 ID 記錄稽核項目。執行中的 bot 要重新啟動後才會看到變更。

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
