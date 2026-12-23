[English](../../CONTRIBUTING.md) | 繁體中文

# 貢獻指南

如何設定環境、執行檢查與提交變更。[AGENTS.md](../../AGENTS.md)（英文）是 coding agent 遵循的規則；[架構](../architecture.md)（英文）說明各層如何配合。

## 設定

1. 依 [README 快速開始](../../README.zh-TW.md#快速開始)安裝 runtime、MongoDB 與測試用 bot。
2. 在 `PATH` 上安裝 8.19 以上版本的 [gitleaks](https://github.com/gitleaks/gitleaks#installing)：hook 無法掃描機密時，會拒絕 commit 與 push。
3. 在 Git checkout 中，setup 會安裝 Git hook。若它回報沒有安裝（安裝指令碼不會取代自訂 hook），請先檢查訊息，再執行 `bash scripts/install-hooks.sh`；這個指令碼隨時可以重新執行。

| Hook         | 執行內容                                                                                             |
| ------------ | ---------------------------------------------------------------------------------------------------- |
| `pre-commit` | 檢查已 stage 變更的空白字元並以 gitleaks 掃描、對已 stage 檔案執行 Prettier、不阻擋的 owner-doc 警告 |
| `commit-msg` | 拒絕不符合 `<type>(<scope>): <subject>` 的標題，以及 [AI 署名](#commit) trailer                      |
| `pre-push`   | 以 gitleaks 掃描要 push 的 commit；push 到 `main` 前執行所有檢查（`npm run verify`）                 |

`npm run install-lock` 重新安裝鎖定的相依套件；`npm run setup` 重新執行 setup，例如在 `.nvmrc` 或字型版本變更之後。`PLEIADES_NODE_PREFIX` 可指定其他 Node prefix 供指令使用（setup 期間請取消設定），`PLEIADES_FONT_DIR`（絕對路徑）可指定其他字型目錄。

## 檢查

`npm run verify` 會平行執行所有檢查，再執行含覆蓋率的測試；任一 Vitest project 沒有收集到測試時會失敗。pre-push hook 執行同一份清單；CI 另外加上 release 建置與自己的 gitleaks 掃描。請修正失敗的根本原因，不可略過 hook、測試或斷言。

| 指令                                  | 檢查內容                                                                   |
| ------------------------------------- | -------------------------------------------------------------------------- |
| `npm run typecheck`                   | TypeScript                                                                 |
| `npm run lint`                        | ESLint，包含分層邊界；有任何警告就失敗                                     |
| `npm run format:check`                | Prettier；`npm run format` 可修正                                          |
| `npm run test`                        | 所有 Vitest project；只允許 loopback 連線，`.only` 會讓執行失敗            |
| `npm run test:unit`, `test:int`       | 單元測試；整合測試（記憶體內 MongoDB）與不需資料庫的連接埠綁定測試         |
| `npm run test:contract`, `test:i18n`  | 連結預覽與 LLM 供應商的契約；翻譯目錄與原始碼中的 CJK 字面值               |
| `npm run test:tools`                  | `tools/` 下維運工具的測試                                                  |
| `npm run docs:check`                  | 連結、路徑、行數預算、雙語對應檔與語言切換列、agent 文件索引               |
| `npm run knip`, `security`            | 未使用的檔案、export 與相依套件；相依套件的安全性公告                      |
| `npm run build:check`                 | 把 `src/` 編譯到暫存目錄                                                   |
| `npm run handlers:gen`, `config:docs` | 重新產生 handler registry 與[設定參考文件](../reference/config.md)（英文） |

## 提出變更

- 每次變更保持精簡，只做一件事。
- 每個行為變更或錯誤修正，都要新增或更新測試。
- 使用者看得到的文字，兩份翻譯目錄（`en` 與 `zh-TW`）都要補上。
- 在同一個 commit 更新負責你所改動內容的文件；[`scripts/doc-owners.json`](../../scripts/doc-owners.json) 記錄了程式碼路徑與這些文件的對應。
- 給人閱讀的文件以英文為原文，並有標題相同的繁體中文對應檔，放在 `docs/zh-TW/` 下對應的路徑；根目錄 README 的對應檔是 `README.zh-TW.md`。兩者都要更新。每份文件第 1 行是語言切換列，第 2 行留空。
- 行數預算記錄在 [`docs/budgets.json`](../budgets.json)；只能在專門的 `docs(budget): ...` commit 中調高，並說明原因。
- 使用者或維運人員看得到的重要變更，請在同一個 commit 記錄到 [CHANGELOG.md](../../CHANGELOG.md)（英文）的 `[Unreleased]` 下，並寫明需要的維運動作。
- 發布版本時，在同一個 commit 把 `[Unreleased]` 的項目移到附日期的 `[x.y.z]` 標題下，並設定 `package.json` 的 `version`。本專案不使用 Git tag 或 GitHub Release。

## Commit

- 標題遵循 `<type>(<scope>): <subject>`，type 為 `feat`、`fix`、`refactor`、`chore`、`docs` 或 `test`，使用祈使句、約 50 個字元；內文說明原因。
- 需要維運人員處理的 commit，要在 `BREAKING CHANGE:` footer 說明要做的動作與 rollback 影響。
- 不加 AI 共同作者或「Generated with」trailer。

## Branch 與 pull request

- `main` 是唯一長期存在的 branch，禁止刪除與 force-push。push 到 `main` 後，[LCM](operations.md#部署) 會在 CI 通過時把它部署到正式環境。
- 小型、低風險且容易驗證的變更直接 commit 到 `main`。功能、重構、高風險或多步驟的工作使用 `<type>/<kebab-case-subject>` branch，在本機以 squash merge 合併；若 commit 已經整理乾淨，則以 rebase 加 fast-forward 合併。
- 外部貢獻者請開 pull request 並填寫範本。

## 相依套件更新

Dependabot 只會為有安全性公告的相依套件開 pull request，一般版本更新改為手動進行。新增 override 前先執行 `npm explain <package>`。以下主版本與技術堆疊的其他部分綁在一起，升級前先評估相依的一方能否一起升：

- `typescript` 7 以上：原生編譯器，需要 ts-node 與 typescript-eslint 支援。
- `@types/node` 25 以上：須與 `.nvmrc` 的 Node 主版本一致。
- `undici`：安全性 override，必須維持在 discord.js 使用的主版本；它也是直接相依套件（HTTP client 的位址防護），兩處版本範圍須保持一致，否則 npm 會拒絕安裝。每次升級 discord.js 時重新檢查這個 override，待上游包含修正後移除。
- `NotoColorEmoji.ttf`：保留 CBDT 版本；node-canvas 的 cairo 無法繪製 COLRv1 彩色字型。

## 回報安全問題

發現漏洞時不要開公開 issue，請依照 [SECURITY.md](SECURITY.md) 處理。
