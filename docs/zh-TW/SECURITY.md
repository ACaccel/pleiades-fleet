[English](../../SECURITY.md) | 繁體中文

# 安全政策

## 支援的版本

只有 `main` 上的最新 commit 會收到安全修補。部署時應追蹤 `main`；已標記的版本不會另外修補。

## 回報漏洞

請透過 GitHub 的[私人漏洞回報](https://github.com/ACaccel/pleiades-fleet/security/advisories/new)私下回報。內容請包含受影響的 bot 或路徑、重現方式，以及你預期的影響。請勿為此開公開的 issue、pull request 或討論。

## 範圍

- `src/` 中的 bot 及其 slash command、元件與事件處理。
- 僅綁定本機迴路（loopback）的 HTTP 端點：konata 的通知轉發，以及 Nijika 與 Tomori 的地震預警 API。
- 儲存庫中 `scripts/`、`bin/` 與 `tools/` 下的指令稿與維運工具，包含發布建置與主機遷移工具。

## 不在範圍內

- Discord 本身、其用戶端與 API 行為。
- bot 讀取的第三方網站與服務，例如社群媒體代理、MEE6、LLM 供應商與中央氣象署。
- 需要主機、部署帳號或 Discord bot token 已遭入侵才能成立的發現。

## 回應

我們會在 7 天內確認收到回報。經確認的問題會在 30 天內提供修補或緩解計畫，並在修補合併到 `main` 之後公布安全公告。
