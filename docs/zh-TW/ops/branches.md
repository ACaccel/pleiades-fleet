[English](../../ops/branches.md) | 繁體中文

# Branch 與相依套件更新

## Branch

| Branch      | 用途                                                                                                       |
| ----------- | ---------------------------------------------------------------------------------------------------------- |
| `main`      | 唯一長期存在的 branch；一般工作直接 commit 到此；[LCM](https://github.com/ACaccel/LCM)（獨立專案）由此部署 |
| `feature/*` | 大型或高風險工作的選用 branch；從 `main` 分出，以 PR merge 回去                                            |

`main` 禁止刪除與 force-push。pre-push hook 會在 push 到 `main` 之前執行所有檢查，LCM 也只會在 CI 通過後才部署 `main` 的 commit。pull request 需要通過完整的 CI 檢查，並填寫範本。

## 不發行版本

本專案沒有版本號、標籤、GitHub Release 或 changelog：每個 CI 通過的 `main` commit 就是目前的版本。需要操作者處理的 commit 會附上 `BREAKING CHANGE:` footer，說明要做的動作與 rollback 影響；可用 `git log --grep 'BREAKING CHANGE'` 列出。

## 相依套件更新

Dependabot 只會為有安全性公告的相依套件開 pull request，一般版本更新改為手動進行。以下主版本與技術堆疊的其他部分綁在一起，升級前先評估相依的一方能否一起升：`typescript` 7 以上（原生編譯器，需要 ts-node 與 typescript-eslint 支援）、`@types/node` 25 以上（須與 `.nvmrc` 的 Node 主版本一致）、`undici` 的主版本（override 必須維持在 discord.js 使用的主版本）。
