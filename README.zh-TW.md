[English](README.md) | 繁體中文

# Pleiades

以 TypeScript、discord.js 和 MongoDB 打造的多人格 Discord bot 框架。
每個 bot 以獨立的 process 執行，並由共用的 plugin 系統組合出各自的功能，所有回覆都支援英文與繁體中文。

- **直接使用：** tomori（在 Discord 上顯示為「初華黑大將軍」）是公開的 bot，[邀請到你的伺服器](https://discord.com/oauth2/authorize?client_id=892391543061770291)後執行 `/help` 查看功能。
- **自行架設：** 自己執行任一個 bot，每個 bot 各自建立一個 Discord application。

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/node-24.22.1-brightgreen)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-blue)](tsconfig.json)

## Bot 一覽

| Bot           | 執行                  | 必要環境變數                      | 角色                                                                              |
| ------------- | --------------------- | --------------------------------- | --------------------------------------------------------------------------------- |
| `nijika`      | `npm run nijika`      | `TOKEN`, `CLIENT_ID`, `MONGO_URI` | 社群 bot：伺服器設定、連結預覽、訂閱、活動、地震警報、`/db`                       |
| `tomori`      | `npm run tomori`      | `TOKEN`, `CLIENT_ID`, `MONGO_URI` | 與 nijika 相同的社群 bot，但沒有 `/db`                                            |
| `konata`      | `npm run konata`      | `TOKEN`, `CLIENT_ID`, `MONGO_URI` | 供白名單使用者使用的 LLM 聊天，以及本機通知轉發                                   |
| `gopher`      | `npm run gopher`      | `TOKEN`, `CLIENT_ID`              | 自架的 LLM 自動回覆，以及每日頭像與暱稱同步；不使用資料庫                         |
| `msg-archive` | `npm run msg-archive` | `TOKEN`, `CLIENT_ID`, `MONGO_URI` | 唯一寫入[訊息封存](docs/zh-TW/guides/message-archive.md)的 bot；只提供 `/archive` |

每個 bot 只會提供其 `config.json` 中列出的指令。`/help` 會顯示此伺服器已開啟的自動功能（連結預覽、本子閱讀器、自動回覆等）與成員可執行的指令，並隱藏僅限管理員的項目。指令名稱維持英文；Discord 會依各成員的用戶端語言，以英文或繁體中文顯示指令說明，回覆則依伺服器語言。

## 功能

- **伺服器設定。** Tomori 與 Nijika 的私人 [`/settings`](docs/zh-TW/guides/settings.md) 面板，讓各伺服器自行管理功能、頻道、語言與時區，也可以輪換伺服器名稱與圖示。
- **管理。** `/vote timeout` 按鈕投票，可處以禁言或封鎖訊息；另有[討論串管理](docs/zh-TW/guides/thread-moderation.md)，包含投票封鎖與經私訊審核的代理人。
- **公告。** [`/announce`](docs/zh-TW/guides/announcements.md) 可預覽、發布或排程 Components V2 公告，並可附上圖片與身分組提及。
- **社群工具。** 抽獎、活動與點名、臨時與自助身分組、MEE6 等級身分組與排行榜、[每日趣味運勢](docs/zh-TW/guides/fun-readings.md)，以及各伺服器可用 `/change_avatar` 切換的 bot [角色](docs/zh-TW/guides/settings.md#換頭像角色)。
- **自動回覆。** 關鍵字、隨機、骰子與特殊表情符號回覆；成員以 `/reply add` 新增，`/reply list` 會開啟私人面板，所有人都能瀏覽全部回覆並刪除自己新增的回覆（管理員可刪除任何一則）。
- **社群媒體。** 預覽 X、Facebook、Threads、Instagram、Reddit、Bilibili、Pixiv 與巴哈姆特連結，在年齡限制頻道提供圖庫閱讀器，並以 `/feed` 訂閱 X、巴哈姆特與 YouTube，支援關鍵字過濾。
- **LLM 聊天。** 透過 `/ai` 使用 OpenAI、Anthropic、Gemini 與 xAI 聊天，可設定各模型的允許清單與用量限制。
- **訊息封存。** 即時擷取、可續傳的完整備份，以及選用的定期排程，皆由 `/archive` 控制。
- **活動報表。** 由封存資料產生、並依頻道可見度過濾的 [`/traffic`](docs/zh-TW/guides/message-archive.md#活動報表) 儀表板。
- **事件鏡像。** 將訊息編輯、刪除與身分組異動發布到事件頻道，並保留被刪除的附件。
- **地震警報。** Nijika 與 Tomori 提供本機呼叫端傳來的預警，以及 CWA 地震報告；由各伺服器在 `/settings` 自行啟用。
- **維運工具。** 唯讀的 `/db` 檢視、konata 的通知轉發 API、指令記錄與 `/bug_report` 工單。

## 快速開始

需求：Linux x64 或 arm64、用於啟動的 Node.js 18+、支援 xz 的 `tar`、MongoDB（gopher 以外的每個 bot 都需要），以及每個 bot 各一個 Discord application；設定方式見 [Discord 應用程式設定](docs/zh-TW/ops/local-setup.md#discord-應用程式設定)。

```bash
git clone https://github.com/ACaccel/pleiades-fleet.git
cd pleiades-fleet
bash scripts/setup-env.sh
export PATH="$(dirname "$(node scripts/runtime.mjs path)"):$PATH"
cp src/bot/nijika/config.example.json src/bot/nijika/config.json
```

在 `config.json` 填入你的 Discord ID 與指令，並建立 `src/bot/nijika/.env`，寫入 `TOKEN`、`CLIENT_ID` 與 `MONGO_URI`。這兩個檔案都不要放進版本控制。

```bash
npm run register nijika -- --dry-run # preview the commands
npm run register nijika              # register one bot
npm run nijika
```

全域註冊會移除伺服器範圍的指令，詳見[本機設定](docs/zh-TW/ops/local-setup.md#註冊-slash-command)。

## 文件

### 在伺服器中使用 bot

| 需求                               | 文件                                                 |
| ---------------------------------- | ---------------------------------------------------- |
| 以 `/settings` 管理伺服器          | [伺服器設定](docs/zh-TW/guides/settings.md)          |
| 管理討論串                         | [討論串管理](docs/zh-TW/guides/thread-moderation.md) |
| 發布公告                           | [公告](docs/zh-TW/guides/announcements.md)           |
| 使用封存、`/archive` 與 `/traffic` | [訊息封存](docs/zh-TW/guides/message-archive.md)     |
| 了解 `/fun gay` 運勢               | [每日趣味運勢](docs/zh-TW/guides/fun-readings.md)    |

### 自行架設與維運

| 需求                     | 文件                                                                  |
| ------------------------ | --------------------------------------------------------------------- |
| 在本機安裝與執行         | [本機設定](docs/zh-TW/ops/local-setup.md)                             |
| 設定 bot                 | [設定](docs/zh-TW/configuration.md)                                   |
| 建置與部署               | [部署](docs/zh-TW/ops/deploy.md)                                      |
| 維運、復原或重建部署環境 | [維運手冊](docs/zh-TW/ops/runbook.md)                                 |
| 升級既有安裝             | [升級說明](CHANGELOG.md)（英文）                                      |
| 遷移到另一台主機         | [遷移手冊](docs/zh-TW/tools/migration/README.md)                      |
| 從 Windows 發送地震警報  | [Windows 呼叫端](docs/zh-TW/tools/earthquake-alert/windows/README.md) |

### 參與開發

| 需求               | 文件                                                         |
| ------------------ | ------------------------------------------------------------ |
| 設定環境與提交變更 | [貢獻指南](docs/zh-TW/CONTRIBUTING.md)                       |
| 了解設計           | [架構](docs/architecture.md)（英文）                         |
| 發布版本           | [發布](docs/zh-TW/ops/releasing.md)                          |
| 量測封存效能       | [封存效能測試](docs/zh-TW/tools/archive-benchmark/README.md) |
| 檢視各版本異動     | [Changelog](CHANGELOG.md)（英文）                            |

## 貢獻與安全

請參閱 [CONTRIBUTING.md](docs/zh-TW/CONTRIBUTING.md)。如需回報安全漏洞，請依 [SECURITY.md](docs/zh-TW/SECURITY.md) 的說明私下回報。

## 授權

[MIT](LICENSE)。
