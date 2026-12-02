[English](deploy.md) | 繁體中文

# 部署

自行架設的控制平面 LCM 會把各 bot 建置成單一唯讀 release，並從中為每個 bot
執行一個 `<service>@<instance>` systemd unit。LCM 會在 CI 通過後部署 `main` 的 commit。
repository 沒有其他部署工具。

## 建置

```bash
npm run build:release   # Node 24 and npm on PATH, network access; no Conda, no tests
```

[`scripts/build-release.mjs`](../../scripts/build-release.mjs) 會寫出 `.release/`：

| 路徑            | 內容                                                                |
| --------------- | ------------------------------------------------------------------- |
| `bin/start.cjs` | [launcher](#launcher)                                               |
| `dist/`         | 由 `src/` 編譯出的 JavaScript 與 source map，路徑別名已解析；語系檔 |
| `assets/`       | 靜態檔案，不含 symlink                                              |
| `package*.json` | 相依套件 lock                                                       |
| `node_modules/` | 只有正式環境相依套件                                                |
| `fonts/`        | `NotoSansCJKtc-VF.ttf` 與 `NotoColorEmoji.ttf`                      |

建置會用 `tsconfig.build.json` 對 `src/` 做型別檢查，有任何錯誤就失敗；沒有 `node_modules`
的 checkout 會先執行 `npm ci --ignore-scripts` 取得編譯器。若有設定 `$LCM_INPUTS_DIR/fonts`，
字型取自該處，否則取自本機字型目錄。建置最後會在另一個目錄中用 `start.cjs --check` 載入每個 bot，
藉此證明整個目錄樹是自足的。CI 的 `release` job 執行相同的建置；`npm run build:check`
則編譯到暫存目錄。

## Launcher

`node bin/start.cjs [--check] [<bot>]` 啟動編譯好的 `dist/bot/<bot>/index.js`，
並開啟 source map。bot 由引數或 `PLEIADES_BOT` 指定；沒有 `dist/bot/<bot>/index.js` 的名稱會以 exit code 2 結束。
release 建置從 `src/bot/<bot>/index.ts` 目錄取得 bot 清單，launcher 則讀取其編譯結果（[`bin/bots.cjs`](../../bin/bots.cjs)）。
它會把 `NODE_ENV` 預設為 `production`，`PLEIADES_FONT_DIR` 預設為 `<release>/fonts`。
`--check` 會載入程式碼、字型與設定，印出 `ok <bot>` 後結束，不會連線到 Discord。

## 執行個體設定

所有執行個體共用同一個 release；每個執行個體各有自己的環境變數檔與 `config.json`。

| 設定                                        | 執行個體的值                                             |
| ------------------------------------------- | -------------------------------------------------------- |
| `TOKEN`, `CLIENT_ID`, `MONGO_URI`, API keys | 環境變數檔；不需要 `.env`                                |
| `PLEIADES_BOT`                              | 該 bot，除非以第一個引數傳入                             |
| `PLEIADES_CONFIG_FILE`                      | 該 bot 的 `config.json` 絕對路徑                         |
| `PLEIADES_DATA_DIR`, `LOG_DIR`              | 可寫入狀態目錄中的絕對路徑；兩者都必須設定               |
| `NOTIFY_API_PORT`, `EARTHQUAKE_ALERT_PORT`  | LCM 分配給該執行個體的 port；bot 會忽略 `PORT` 與 `HOST` |

| Bot                | 各 bot 的金鑰                                               | Port (127.0.0.1)        |
| ------------------ | ----------------------------------------------------------- | ----------------------- |
| `konata`           | `TOKEN`, `CLIENT_ID`, `XAI_API_KEY`, `NOTIFY_API_KEY`       | `NOTIFY_API_PORT`       |
| `nijika`, `tomori` | `TOKEN`, `CLIENT_ID`, `EARTHQUAKE_ALERT_KEY`, `CWA_API_KEY` | `EARTHQUAKE_ALERT_PORT` |
| 僅 `nijika`        | `MONGO_INSPECT_URI`（啟用 `/db` 後）                        |                         |
| `msg-archive`      | `TOKEN`, `CLIENT_ID`                                        | 無                      |

`MONGO_URI` 以及選用的 logging 與等待設定可放在同一個共用環境變數檔。每個使用資料庫的 bot 會在登入前等待
MongoDB，逾時則以 1 結束，因此 `Restart=on-failure` 能涵蓋資料庫持續停擺的情況。
`LOG_DIR` 留空時 log 會送到 journal；啟動時的致命錯誤一律會寫到 stderr。

## LCM 文件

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

主機會授予建置一個名為 `fonts` 的輸入，內含兩個字型檔
（`lcm host allow ... --input fonts=<directory>`）。

## 操作

- **更新與 rollback。** LCM 從 `main` 重新建置並保留先前的 release。rollback 只還原程式碼與相依套件，
  不還原設定、資料庫寫入或 Discord 訊息；rollback 前請先查看[升級說明](../upgrading.zh-TW.md)。
- **新指令。** 指令必須先列入該執行個體的 `config.json`、重新啟動執行個體，並從擁有相同 `commands`
  與 `CLIENT_ID` 的 checkout 執行 `npm run register -- -t <bot>`，才會出現在 Discord。
- **重新啟動與 log。** 使用 `systemctl restart <service>@<instance>` 與
  `journalctl -u <service>@<instance>`。設定變更需要重新啟動。
- **資料庫。** MongoDB 備份由 LCM 負責；參閱 [runbook](runbook.zh-TW.md)。
- **msg-archive。** 被部署中斷的完整備份會自動續跑。只有列在
  `archive_runtime.storage.additional_roots` 的 release 外狀態目錄，才會計入它的儲存空間預算。
