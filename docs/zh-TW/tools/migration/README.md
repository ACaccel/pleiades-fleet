[English](../../../../tools/migration/README.md) | 繁體中文

# 遷移資料庫與本機檔案

應用程式碼由 Git clone 提供。本工具搬移**所有應用程式的 MongoDB 資料庫**，以及 `.env`、`config.json`、`logs/`、`data/` 與工具備份等**被 gitignore 的檔案**。在任何深度的路徑上，它都會略過 `.git`、`.plan`、`.conda`、`.runtime`、`.conda-fonts`、`.fonts`、`.release`、`.deploy`、`node_modules`、`dist` 與 `coverage`；也會略過根目錄的 `deployment.json`，以及本工具自己的設定、狀態與備份（`tools/migration/config*.json`、`.state`、`runs`、`dump`、`tmp`、`temp`、`.local`、`backups`、`*.tar.gz`、`*.archive.gz`、`*.local.*`）。MongoDB 的 `admin`、`config` 與 `local` 內部資料庫不會匯出；共用的應用程式使用者會重新建立。

## 名詞

| 名詞       | 說明                                                                                                                                                                                                              |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 備份       | 一個目錄，內含資料庫 dump、被忽略的檔案、checksum、`runtime.conf`（記錄應用程式與資料庫的版本）與一個小型復原工具（`tool/`）。                                                                                    |
| 合併式架構 | 舊版。由單一個 Conda 環境（`<checkout>/.conda`，或 checkout 之外的環境）同時提供 Node.js 與 MongoDB 工具。                                                                                                        |
| 分離式架構 | 應用程式執行在官方 Node.js prefix（`<checkout>/.runtime/<versioned-runtime>`，內含 `bin/node` 與 `.pleiades-runtime.json`，由 `npm run setup` 建置）上；MongoDB 工具位於 checkout 之外另一個獨立的 Conda prefix。 |
| 復原環境   | 暫時使用的合併式 Conda 環境（下文命名為 `dc`），由 `bootstrap.sh` 在全新的目標主機上建立。                                                                                                                        |

## 設定

將 `config.example.json` 複製為此 README 旁的 `config.json`。合併式架構在其環境已啟用時不需要設定；分離式架構需要，且 restore 與 verify 必須傳入 `--config /absolute/target-config.json`。

| 欄位                  | 說明                                                                                                                                                      |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `environment`         | 應用程式 prefix：官方 Node.js prefix（例如 `.runtime/node-v24.22.1-linux-x64`），或合併式 Conda 環境。預設依序取 `PLEIADES_NODE_PREFIX`、`CONDA_PREFIX`。 |
| `databaseEnvironment` | 含 `mongod`、`mongodump`、`mongorestore` 與 `mongosh` 的 Conda prefix。預設沿用 `environment`，只有合併式架構能滿足。                                     |
| `mongoEnv`            | 提供 `MONGO_URI` 的 bot `.env`，相對於 checkout。預設為 `src/bot/tomori/.env`。此設定中不放密碼。                                                         |
| `backupDir`           | 自動命名備份的上層目錄，須在 checkout 之外。預設為 checkout 旁的 `pleiades-backups`。                                                                     |

- 路徑一律照字面解讀：兩個環境與 `backupDir` 都請用絕對路徑，不要用 `~`。
- checkout、`backupDir` 與兩個環境不可重疊；唯一的例外是應用程式 prefix 可以是 `<checkout>/.conda`，或位於 `<checkout>/.runtime` 之下。
- 執行檔必須存在於所設定的 prefix 中，不會退回系統或 `PATH`。
- 每次 `mongosh` 呼叫都在關閉 telemetry 的暫時 profile 下執行，因此不會讀寫 `~/.mongodb`。
- 版本與應用程式資料庫名稱會在匯出時自動偵測。

## 1. 在來源端匯出

在目前的 checkout 內執行。先預覽資料庫名稱與納入的檔案：

```bash
bash tools/migration/migration.sh inspect
```

停止 bot、備份工作與自動重新啟動。保持 MongoDB 執行，然後：

```bash
bash tools/migration/migration.sh export --writers-stopped
```

這會在 `backupDir` 下建立新目錄，並印出其路徑與來源 Git commit。它不會替你停止任何處理程序：在 cutover 之前，所有會寫入資料庫或檔案的處理程序都要保持停止。已追蹤的變更與未被忽略的未追蹤檔案不會備份，請另行透過 Git 發布想要的應用程式版本。

透過 SSH 複製印出的目錄（替換路徑、帳號與 port）：

```bash
scp -P SSH_PORT -r /absolute/printed-backup-directory USER@HOST:~/pleiades-backup
```

目的地必須是尚不存在的路徑。備份含有機密資料，請妥善保密。不完整的匯出沒有有效的 manifest，無法還原。

## 2. 準備目標主機並 clone

目標主機需要 Linux/glibc、Bash、coreutils、tar，以及 curl 或 wget（或本機複製的 installer）。事先不需要安裝 Conda、Node、MongoDB、npm 或 Git。Bootstrap 會在不使用 sudo 的情況下安裝這些，以及原生建置相依套件：

```bash
bash ~/pleiades-backup/tool/bootstrap.sh --env dc \
  --runtime ~/pleiades-backup/runtime.conf --apply
source ~/miniforge3/etc/profile.d/conda.sh
conda activate dc
git clone https://github.com/ACaccel/pleiades-fleet.git ~/pleiades-fleet
cd ~/pleiades-fleet
git checkout <source commit printed by export>
```

- 省略 `--apply` 即為預覽。若 Conda 要放在別處，請使用 `--prefix /absolute/conda`，之後啟用該安裝。
- Miniforge release 固定在 `bootstrap-runtime.conf`；其 installer 與 SHA256 取自該固定的[官方 release](https://github.com/conda-forge/miniforge/releases)。
- 資料庫、Node、npm 與 mongosh 的版本來自備份的 `runtime.conf`，不需要手動列出版本。
- Conda 會安裝 MongoDB、資料庫工具、Python、字型與原生相依套件。
- Node.js 取自對應的 `nodejs.org` HTTPS release，並在解壓縮前以其 `SHASUMS256.txt` 驗證。它位於 `<environment>/.node-runtime`，`bin/node`、`bin/npm` 與 `bin/npx` 連結到它，因此安全性 release 不必等 conda-forge。
- 在 bootstrap 建立的環境上重跑，可能會更新其套件。含有 Conda 管理或手動安裝 Node.js 的環境，會在任何 Conda 變更之前被拒絕：請另取新名稱，並保留舊環境以便 rollback。
- 一律使用備份內部的 `tool/` 目錄，並搭配該備份記錄的來源 commit 還原。不要把備份的 `runtime.conf` 與其他 commit 的 bootstrap 混用。

## 3. 還原並執行

在乾淨的 clone 內，啟用 `dc` 後：

```bash
bash ~/pleiades-backup/tool/migration.sh restore ~/pleiades-backup
```

一個指令會依序完成：

1. 安裝鎖定的應用程式相依套件（`npm ci`）。
2. 還原被忽略的檔案。
3. 建立專用的本機 MongoDB，預設為 checkout 旁的 `mongodb-<checkout-name>`（可用 `--mongo-dir PATH` 覆寫）。驗證維持啟用，並綁定在 localhost；應用程式憑證與 `.env` 內容會原樣保留。
4. 還原每個應用程式資料庫，然後驗證筆數、view、index 與檔案 checksum。

既有的 runtime 檔案與 MongoDB 資料或設定絕不會被覆寫。預先建立的 MongoDB 目錄，只有在其中恰好只有所設定的資料庫 runtime（`<mongo-dir>/.conda`）、沒有其他項目時才會被接受。來源的 MongoDB port 必須可用。

MongoDB 會持續執行；bot 不會啟動。若有使用 webhook 或 API，請更新其路由。不需要註冊 slash command。此工具不會安裝 systemd 服務。

- 若要從復原環境暫時執行 bot，請把 `PLEIADES_NODE_PREFIX` 設為 bootstrap 安裝的 Node.js prefix（`$CONDA_PREFIX/.node-runtime/node-v<version>-linux-<arch>`），把 `PLEIADES_FONT_DIR="$CONDA_PREFIX/fonts"` 設好，並確認 checkout 固定的 Node 與 npm 版本。
- 若要長期部署，請先轉成下方的分離式架構，再依[維運](../../operations.md#部署)操作。

bot 啟動前要再次檢查時：

```bash
bash ~/pleiades-backup/tool/migration.sh verify ~/pleiades-backup
```

## 轉換為分離式架構

匯出可以直接讀取分離式來源，使用範例設定即可。`runtime.conf` 分別記錄應用程式與資料庫的版本；runtime 執行檔與各機器專屬的 systemd 部署狀態都不會複製。Bootstrap 只會建立合併式的復原環境，因此分離式來源要先以上述步驟 1 到 3 復原（依備份中的版本清單 bootstrap、clone 來源 commit、還原、verify），再轉成分離式架構。隔離的 MongoDB drill 涵蓋兩種架構的匯出與還原。

1. 取消設定 `PLEIADES_NODE_PREFIX`，再執行 `npm run setup`。它會建置 checkout 的 `.runtime/<versioned-runtime>` Node.js prefix、把字型安裝到 `.fonts/`，並安裝鎖定的相依套件。保留復原環境以便 rollback。
2. 執行 `bash scripts/setup-mongo.sh /absolute/mongodb-pleiades/.conda` 建置獨立的資料庫 runtime。確認其版本與 `runtime.conf` 相符；不要把這一步與資料庫升級合併進行。
3. 把本機的遷移設定改為新的應用程式與資料庫 prefix。保留已還原的資料路徑、MongoDB 設定與憑證。
4. 在 [LCM](https://github.com/ACaccel/LCM)（另一個獨立的部署專案，見[維運](../../operations.md#部署)）註冊服務，乾淨地停止復原用伺服器，並一次完成 cutover。絕不要讓兩個伺服器使用同一個 `dbPath`。啟用 bot 前先確認就緒。

另一種做法是在還原前先備妥兩個 runtime（版本與匯出時相同），在外部的目標設定中設定 `environment` 與 `databaseEnvironment`，並傳給 restore 與 verify。資料庫上層目錄可以只有 `.conda`；若已有 `data`、log 或設定，restore 會直接失敗而不繼續。

## 失敗與 rollback

失敗的 restore 只會停止它自己啟動的 MongoDB，並保留不完整的檔案。重試時請用全新的 clone 與 MongoDB 目錄，不要為了繞過衝突而刪除資料。被強制結束的處理程序可能在 `.git/pleiades-migration/` 下留下鎖：確認相關處理程序已結束後才能移除。在目標主機正常運作前，請保留來源。目標主機寫入資料後再 rollback，必須先整合那些新寫入；絕不要讓兩台主機同時使用相同的 bot token 執行。

支援的範圍：使用單一共用、經 `admin` 驗證的應用程式憑證的單機本機 MongoDB。Replica set、sharding、其他管理使用者與版本升級不在範圍內。資料庫 verify 比對的是筆數與 metadata，而非每份文件的內容，因此必須讓所有寫入者完全停止。

## 測試

`npm run test:tools -- tools/migration` 會執行單元測試。隔離的 MongoDB drill（`mongo.integration.test.ts`）針對一個用完即丟的 `mongod` 匯出並還原兩種架構。除非 `MIGRATION_TEST_BIN_DIR` 指向含有 `mongod`、`mongodump` 與 `mongorestore` 的目錄，且 `PATH` 上有 `mongosh`，否則會被跳過。`Migration drill` workflow（`.github/workflows/migration-drill.yml`）用 `scripts/setup-mongo.sh` 準備它們，若 drill 被跳過則失敗。它會在 drill 所依賴的檔案變更時（路徑清單在 workflow 中）、每週，以及手動觸發時執行；它不是必要檢查。在本機執行：

```bash
CONDA_EXE="$(command -v conda)" bash scripts/setup-mongo.sh /tmp/pleiades-mongo
MIGRATION_TEST_BIN_DIR=/tmp/pleiades-mongo/bin PATH="$PATH:/tmp/pleiades-mongo/bin" \
  npm run test:tools -- tools/migration/mongo.integration.test.ts
```

測試絕不使用正式環境資料庫或 bot 憑證。一次性的資料遷移見 [one-off](one-off/README.md)。
