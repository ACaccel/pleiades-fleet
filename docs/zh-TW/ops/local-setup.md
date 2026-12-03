[English](../../ops/local-setup.md) | 繁體中文

# 本機設定

如何安裝開發用 runtime、執行 bot 並註冊其指令。
已部署的執行個體改用 [LCM](https://github.com/ACaccel/LCM)（另一個獨立專案，負責部署與維運）建置的 release，見[部署](deploy.md)。

## 前置需求

- Linux x64 或 arm64。
- 一個 bootstrap Node.js 18+（僅用於執行 setup），以及支援 xz 的 `tar`。
- 除 gopher 外，每個 bot 都需要一個開發用 MongoDB。整合測試會自行啟動記憶體內的 MongoDB。

## 安裝

```bash
git clone git@github.com:ACaccel/pleiades-fleet.git
cd pleiades-fleet
bash scripts/setup-env.sh
export PATH="$(dirname "$(node scripts/runtime.mjs path)"):$PATH"
```

Setup 會下載[圖表字型](#字型)，並從 nodejs.org 下載 [`.nvmrc`](../../../.nvmrc) 固定的
Node.js 版本，驗證兩者的 SHA-256 checksum，在 `.runtime/` 下安裝 npm 10.9.2，移除它先前為其他版本
安裝的 runtime（`.runtime` 是 symlink 或仍有程序在使用時則保留），執行 `npm ci`，並檢查中文與彩色
emoji 能否正常顯示。npm 指令一律透過 [`scripts/runtime.mjs`](../../../scripts/runtime.mjs)
執行，由它選用該 runtime；`export` 則讓這個 shell 的預設 npm 也指向它。

- `npm run install-lock` 重新安裝鎖定的相依套件；`npm run setup` 更新環境。
- `PLEIADES_NODE_PREFIX` 可指定其他 Node prefix 供指令使用（setup 期間請取消設定）；
  `PLEIADES_FONT_DIR`（絕對路徑）可指定其他字型目錄。

## 字型

[`scripts/setup-fonts.mjs`](../../../scripts/setup-fonts.mjs) 會從固定版本的 GitHub release
下載圖表字型到 `.fonts/` 並逐一驗證 SHA-256；repository 不收錄任何字型檔。在 `.fonts/` 出現之前
就設定好的 checkout，會繼續使用 `.conda-fonts/fonts`，直到再次執行 setup。

| 版本                   | 檔案                   | 用途                                     |
| ---------------------- | ---------------------- | ---------------------------------------- |
| Noto Sans CJK 2.004    | `NotoSansCJKtc-VF.ttf` | 圖表文字；必要                           |
| Noto Color Emoji 2.034 | `NotoColorEmoji.ttf`   | 圖表中的彩色 emoji；選用，缺少時顯示文字 |

升級時請保留 CBDT 版本的 `NotoColorEmoji.ttf`：node-canvas 的 cairo 無法繪製 COLRv1 彩色字型。

## Git hooks

每個 clone 安裝一次（installer 不會取代自訂 hook）：

```bash
bash scripts/install-hooks.sh
```

| Hook         | 執行內容                                                                                             |
| ------------ | ---------------------------------------------------------------------------------------------------- |
| `pre-commit` | 檢查已 stage 變更的空白字元、對已 stage 檔案執行 Prettier，並顯示不阻擋的 owner-doc 警告             |
| `commit-msg` | 拒絕不符合 `<type>(<scope>): <subject>` 的標題                                                       |
| `pre-push`   | 以 gitleaks 掃描要 push 的 commit（已安裝時）；push 到 `main` 前執行所有品質檢查（`npm run verify`） |

pre-commit 的 Prettier 檢查讀取每個已 stage 檔案在工作目錄中的版本。
當你只 stage 程式碼而沒有對應文件時，owner-doc 警告會列出
[`scripts/doc-owners.json`](../../../scripts/doc-owners.json) 中的文件。

## Discord 應用程式設定

在 [Discord Developer Portal](https://discord.com/developers/applications) 為每個 bot 各建立一個 application。
`CLIENT_ID` 是 application ID，`TOKEN` 取自 Bot 頁面。

- 在 Bot 頁面開啟 privileged gateway intents：每個 bot 都需要 Server Members 與 Message Content，
  guild-observer 類 bot（nijika、tomori、msg-archive）另需 Presence。未開啟時登入會失敗並出現
  `Used disallowed intents`。
- 以 `bot` 與 `applications.commands` 兩個 scope 邀請 bot，並授予其功能所需的權限。

## 設定 bot

```bash
cp src/bot/nijika/config.example.json src/bot/nijika/config.json
```

建立 `src/bot/nijika/.env`，填入 `TOKEN`、`CLIENT_ID`、`MONGO_URI` 與功能所需的金鑰；
參閱[設定](../configuration.md)。這兩個檔案都已被 Git 忽略。

## 執行

```bash
npm run nijika   # or tomori, konata, gopher, msg-archive
```

## 註冊 slash command

註冊與執行、部署是分開的。

```bash
npm run register                                     # every bot with config.json and .env
npm run register nijika -- --dry-run                 # preview names and descriptions
npm run register nijika -- --dev-guild <guild_id>    # one test guild, applies at once
npm run register nijika                              # global
```

- bot 名稱不需要 `--`；選項要放在 `--` 之後，否則 npm 會吃掉它們，指令會拒絕執行。它會像 bot 一樣載入並驗證各 bot 的設定；設定了 `PLEIADES_CONFIG_FILE` 時，請指定 bot 名稱。
- **全域註冊會移除每個 guild 中屬於該 guild 的指令。** 加上 `--keep-guild-commands`
  可保留它們，或用 `--cleanup-guild-commands` 只做移除。
- 全域變更最多可能需要一小時才會出現。
- 未指定 bot 時，單一 bot 失敗不會中斷其他 bot，但指令會以非零狀態結束並列出失敗者。
  `--dev-guild` 必須指定 bot。
- Tomori 與 Nijika 一律會註冊 `/settings`。
