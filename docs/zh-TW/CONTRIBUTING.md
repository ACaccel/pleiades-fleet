[English](../../CONTRIBUTING.md) | 繁體中文

# 貢獻指南

感謝你協助改進 Pleiades。本頁說明如何提出變更；專案規則本身寫在 [AGENTS.md](../../AGENTS.md)（英文），人與 coding agent 都遵循同一份。

## 開始之前

1. 依[本機設定](ops/local-setup.md)準備執行環境與測試用 bot。
2. 每個 clone 只需安裝一次 Git hook：`bash scripts/install-hooks.sh`。
3. 閱讀 [AGENTS.md](../../AGENTS.md)（英文）了解四項架構規則與「修改 X 之前先讀 Y」對照表，並閱讀[架構](../architecture.md)（英文）了解各層如何配合。

## 提出變更

- 每次變更保持精簡，只做一件事。
- 每個行為變更或錯誤修正，都要新增或更新測試。
- 使用者看得到的文字，兩份翻譯目錄（`en` 與 `zh-TW`）都要補上。
- 在同一個 commit 更新你所改動內容對應的文件；[`scripts/doc-owners.json`](../../scripts/doc-owners.json) 記錄了程式碼路徑與負責文件的對應。人類閱讀的文件有英文與繁體中文兩個版本（繁體中文版放在 `docs/zh-TW/`，路徑對應英文版；根目錄 README 的對應檔是 `README.zh-TW.md`），兩者都要更新。
- 不要編輯 `CHANGELOG.md`；它在發布版本時才撰寫。

## 檢查

commit 之前先執行所有檢查：

```bash
npm run verify
```

它會平行執行型別檢查、release 建置檢查、lint、格式檢查、handler codegen、產生的設定參考文件檢查、Knip（完整與正式環境）、相依套件稽核與文件檢查，再執行含覆蓋率的測試；清單定義在 [`scripts/run-gates.mjs`](../../scripts/run-gates.mjs)，與 pre-push hook 和 CI 相同。若已安裝 [gitleaks](https://github.com/gitleaks/gitleaks)，pre-push hook 也會掃描要 push 的 commit。請修正失敗的根本原因，不可略過 hook、測試或斷言。`npm run format` 可修正格式。

## Commit 與 pull request

- Commit 訊息遵循 Conventional Commits：`<type>(<scope>): <subject>`，type 為 `feat`、`fix`、`refactor`、`chore`、`docs` 或 `test`，內文說明原因。
- 一般工作直接提交到 `main`；大型或高風險的工作請使用 pull request。branch 模型與發布流程請見[發布](ops/releasing.md)。
- push 之後，確認 GitHub CI 通過。

## 回報安全問題

發現漏洞時不要開公開 issue，請依照 [SECURITY.md](SECURITY.md) 處理。
