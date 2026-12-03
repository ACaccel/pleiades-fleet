[English](README.md) | 繁體中文

# 遷移資料庫與本機檔案

應用程式碼由 Git clone 提供。本工具搬移**所有應用程式的 MongoDB 資料庫**，以及 `.env`、
`config.json`、`logs/`、`data/` 與工具備份等**被 gitignore 的檔案**。它不包含 `node_modules`、
build/coverage 輸出、`.plan`、`.conda`、`.runtime`、`.conda-fonts`、`.deploy`、`deployment.json`，
以及遷移的設定與狀態。MongoDB 的 `admin`、`config` 與 `local` 內部資料庫不會匯出；共用的應用程式使用者會重新建立。

## 設定：來源與分離的目標

將 `config.example.json` 複製為此 README 旁的 `config.json`：

| 欄位                  | 說明                                                                                                                                             |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `environment`         | 官方應用程式 Node.js prefix（含 `bin/node` 與 `.pleiades-runtime.json`），或舊版 Conda 環境。預設依序取 `PLEIADES_NODE_PREFIX`、`CONDA_PREFIX`。 |
| `databaseEnvironment` | MongoDB runtime prefix，含 `mongod`、`mongodump`、`mongorestore` 與 `mongosh`。合併式舊環境預設沿用 `environment`。                              |
| `mongoEnv`            | 提供 `MONGO_URI` 的 bot `.env`，相對於 Git checkout。預設為 `src/bot/tomori/.env`。此設定中不放密碼。                                            |
| `backupDir`           | 自動命名備份的上層目錄，須在 repository 之外。預設為 checkout 旁的 `pleiades-backups`。                                                          |

路徑一律照字面解讀：兩個環境與 `backupDir` 都請用絕對路徑，不要用 `~`。
每次 `mongosh` 呼叫都在關閉 telemetry 的暫時 profile 下執行，因此不會讀寫操作者的 `~/.mongodb`。
應用程式環境可以是 `<checkout>/.runtime/<versioned-runtime>` 或舊版的
`<checkout>/.conda`；資料庫環境必須位於 checkout 之外，除非它就是同一個舊版合併環境。
官方應用程式 prefix 必須明確指定 `databaseEnvironment`；僅含字型的 Conda 環境無法提供 MongoDB 工具。
執行檔必須存在於所設定的 prefix 中，不會退回系統或 PATH。
使用中的合併環境不需要目標設定。分離式目標在 restore 與 verify 時必須傳入 `--config /absolute/target-config.json`。
版本與所有應用程式資料庫名稱會在匯出時自動偵測。

一份**備份**是一個目錄，內含資料庫 dump、被忽略的檔案、checksum 與一個小型復原工具。
此工具把鎖與完成紀錄存放在 Git 的本機 metadata 目錄中。

## 1. 在來源端匯出

在目前的 checkout 內執行。先預覽資料庫名稱與納入的檔案：

```bash
bash tools/migration/migration.sh inspect
```

停止 bot、備份工作與自動重新啟動。保持 MongoDB 執行，然後：

```bash
bash tools/migration/migration.sh export --writers-stopped
```

這會在 `backupDir` 下建立新目錄，並印出其路徑與來源 Git commit。它不會替你停止任何程序。
在 cutover 之前，所有會寫入資料庫或檔案的程序都要保持停止。已追蹤的變更與未被忽略的未追蹤檔案不會備份：
請另行透過 Git 發布想要的應用程式版本。

透過 SSH 複製印出的目錄（替換路徑、帳號與 port）：

```bash
scp -P SSH_PORT -r /absolute/printed-backup-directory USER@HOST:~/pleiades-backup
```

目的地必須是尚不存在的路徑。備份含有 secret，請妥善保密。不完整的匯出沒有有效的 manifest，無法還原。

## 2. 準備目標主機並 clone

目標主機需要 Linux/glibc、Bash、coreutils、tar，以及 curl 或 wget（或本機複製的 installer）。
不需要事先安裝 conda、Node、MongoDB、npm 或 Git。Bootstrap 會在不使用 sudo 的情況下安裝這些，以及原生建置相依套件：

```bash
bash ~/pleiades-backup/tool/bootstrap.sh --env dc \
  --runtime ~/pleiades-backup/runtime.conf --apply
source ~/miniforge3/etc/profile.d/conda.sh
conda activate dc
git clone YOUR_REPOSITORY_URL ~/pleiades-fleet
cd ~/pleiades-fleet
git checkout SOURCE_COMMIT_PRINTED_BY_EXPORT
```

省略 `--apply` 即為預覽。Miniforge release 固定在 `bootstrap-runtime.conf`；其 installer 與 SHA256
取自該固定的[官方 release](https://github.com/conda-forge/miniforge/releases)。
資料庫、Node、npm 與 mongosh 的版本來自備份，不需要手動列出版本。
Conda 會安裝 MongoDB、資料庫工具、Python、字型與原生相依套件。
Node.js 直接取自對應的 `nodejs.org` HTTPS release，並在解壓縮前以其 `SHASUMS256.txt` 驗證。
有版本號的私有安裝位於 `<environment>/.node-runtime`；`bin/node`、`bin/npm` 與 `bin/npx` 連結到它。
這樣就不必等 conda-forge 發布安全性 release。
在轉用 npm 之前匯出的備份保留其內附、以 Yarn 為基礎的復原工具；請搭配記錄的來源 commit 使用該內附工具，
且不要把它的 runtime 清單與較新的 bootstrap 混用。若 conda 要放在別處，請使用 `--prefix /absolute/conda`，之後啟用該安裝。
重複使用此 bootstrap 建立的環境可能會更新其套件。含有 Conda 管理或手動安裝 Node.js 的舊環境，
會在任何 Conda 變更之前被拒絕；請另選全新的復原環境，並保留舊環境以便 rollback。

## 3. 還原並執行

在乾淨的 clone 內，啟用 `dc` 後：

```bash
bash ~/pleiades-backup/tool/migration.sh restore ~/pleiades-backup
```

一個指令就會安裝鎖定的應用程式相依套件、還原被忽略的檔案、建立專用的本機 MongoDB、還原每個應用程式資料庫，
並驗證筆數、view、index 與檔案 checksum。既有的 runtime 檔案、MongoDB 資料或設定絕不會被覆寫。
預先建立的 MongoDB 目的地，只有在其中恰好只有所設定的 `.conda` 資料庫 runtime、沒有其他項目時才會被接受。
MongoDB 目錄預設為 checkout 旁的 `mongodb-<checkout-name>`；可用 `--mongo-dir PATH` 覆寫。
來源的 MongoDB port 必須可用。驗證維持啟用，並綁定在 localhost；應用程式憑證與 `.env` 內容會原樣保留。

MongoDB 會持續執行；bot 不會啟動。若有使用 webhook/API，請更新其路由。
不需要註冊 slash command。此復原工具不會安裝 systemd 服務。若要用目前的 launcher 暫時運作，
請把包含解析出的 `bin/node` 的官方 prefix 設為 `PLEIADES_NODE_PREFIX`，並為 bot 指令設定
`PLEIADES_FONT_DIR="$CONDA_PREFIX/fonts"`，同時確認 checkout 固定的 Node/npm 版本。
歷史來源 commit 保有各自的 launcher 約定。否則請先完成下方的分離設定，再啟動 bot。
若要長期部署，請完成下方的分離 runtime 轉換，並參閱[部署](../../docs/ops/deploy.zh-TW.md)。
bot 啟動前要再次檢查時：

```bash
bash ~/pleiades-backup/tool/migration.sh verify ~/pleiades-backup
```

## 分離 runtime 復原

匯出直接支援以範例設定使用分離式架構。備份的 `runtime.conf` 分別記錄應用程式與資料庫的版本；
runtime 執行檔與各機器專屬的 systemd 部署狀態都不會複製。

可攜式 bootstrap 刻意保留合併環境的介面。它能以上述相同步驟復原分離式來源：
依備份中確切的版本清單 bootstrap 一個專用的復原環境、clone 來源 commit、還原，並在啟動 bot 前 verify。
合併式與分離式的匯出/還原路徑都由隔離的 MongoDB drill 涵蓋。

要把復原後的主機轉成一般的分離式架構：

1. 取消設定暫時的 runtime-prefix 覆寫，再執行 `npm run setup`，建置 checkout 的官方 `.runtime`
   Node.js prefix、`.conda-fonts` 與鎖定的原生相依套件。保留復原環境以便 rollback。
2. 執行 `bash scripts/setup-mongo.sh /absolute/mongodb-pleiades/.conda` 準備獨立的資料庫 runtime。
   確認其版本與 `runtime.conf` 相符；不要把這個轉換與資料庫升級合併進行。
3. 把本機的遷移設定更新為新的應用程式與資料庫 prefix。保留已還原的資料路徑、MongoDB 設定與憑證。
4. 在 [LCM](https://github.com/ACaccel/LCM)（另一個獨立專案，負責部署與維運）註冊服務（[部署](../../docs/ops/deploy.zh-TW.md)），乾淨地停止復原用伺服器，並一次完成 cutover。
   不要讓兩個伺服器對同一個 `dbPath` 執行。啟用 bot 前先確認就緒。

另一種做法是在還原前先備妥兩個 runtime（版本與匯出時相同），在外部的目標設定中設定 `environment` 與
`databaseEnvironment`，並傳給 restore 與 verify。資料庫上層目錄可以只有 `.conda`；
若已有 `data`、log 或設定，restore 會直接失敗而不繼續。

## 失敗與 rollback

失敗的 restore 只會停止它自己啟動的 MongoDB，並保留不完整的檔案。重試時請用全新的 clone 與 MongoDB 目的地；
不要為了繞過衝突而刪除資料。被強制結束的程序可能在 `.git/pleiades-migration/` 下留下鎖；
確認相關程序已結束後才能移除。在目標主機正常運作前，請保留來源。目標主機寫入資料後再 rollback，
必須先整合那些新寫入；絕不要讓兩台主機同時使用相同的 bot token 執行。

支援使用共用的 `admin` 驗證應用程式憑證的單機本機 MongoDB。Replica set、sharding、其他管理使用者與版本升級不在範圍內。
資料庫 verify 比對的是筆數與 metadata，而非每份文件的內容；必須讓所有寫入者完全停止。

## 一次性：回覆類型

`reply-type.ts` 會把各伺服器資料庫中以 `[*]` 關鍵字儲存的自動回覆轉成隨機回覆：`node scripts/runtime.mjs exec ts-node tools/migration/reply-type.ts --mongo-env <bot 的 .env>` 只計數，加上 `--apply` 才轉換，重跑時不會再找到任何項目。

## 測試

`npm run test:tools -- tools/migration` 會執行單元測試。隔離的 MongoDB drill（`mongo.integration.test.ts`）
針對一個用完即丟的 `mongod` 匯出並還原兩種 runtime 架構；除非 `MIGRATION_TEST_BIN_DIR` 指向含有 `mongod`、
`mongodump` 與 `mongorestore` 的目錄，且 PATH 上有 `mongosh`，否則會被跳過。
`Migration drill` workflow（`.github/workflows/migration-drill.yml`）用 `scripts/setup-mongo.sh` 準備它們，
若 drill 被跳過則失敗。它會在 drill 所依賴的檔案變更時（路徑清單在 workflow 中）、每週，以及手動觸發時執行；
它不是必要檢查。在本機執行：

```bash
CONDA_EXE="$(command -v conda)" bash scripts/setup-mongo.sh /tmp/pleiades-mongo
MIGRATION_TEST_BIN_DIR=/tmp/pleiades-mongo/bin PATH="$PATH:/tmp/pleiades-mongo/bin" \
  npm run test:tools -- tools/migration/mongo.integration.test.ts
```

測試絕不使用正式環境資料庫或 bot 憑證。

個別 release 的一次性 `/settings` 遷移見 [one-off](one-off/README.zh-TW.md)。
