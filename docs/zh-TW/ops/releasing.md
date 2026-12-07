[English](../../ops/releasing.md) | 繁體中文

# Branch 與發布

## Branch

| Branch      | 用途                                                                                                       |
| ----------- | ---------------------------------------------------------------------------------------------------------- |
| `main`      | 唯一長期存在的 branch；一般工作直接 commit 到此；[LCM](https://github.com/ACaccel/LCM)（獨立專案）由此部署 |
| `feature/*` | 大型或高風險工作的選用 branch；從 `main` 分出，以 PR merge 回去                                            |

`main` 禁止刪除與 force-push。pre-push hook 會在 push 到 `main` 之前執行所有檢查，LCM 也只會在 CI 通過後才部署 `main` 的 commit。pull request 需要通過完整的 CI 檢查，並填寫範本。

## 版本與標籤

版本遵循[語意化版本](https://semver.org/lang/zh-TW/)。一次發布就是在 `main` 的某個 commit 上建立標籤 `vX.Y.Z`，並建立 GitHub Release；不使用 release branch。`CHANGELOG.md` 只在發布版本時撰寫；升級說明寫在各版本的區段內。

Dependabot 只會為有安全性公告的相依套件開 pull request，一般版本更新改為手動進行。以下主版本與技術堆疊的其他部分綁在一起，升級前先評估相依的一方能否一起升：`typescript` 7 以上（原生編譯器，需要 ts-node 與 typescript-eslint 支援）、`@types/node` 25 以上（須與 `.nvmrc` 的 Node 主版本一致）、`undici` 的主版本（override 必須維持在 discord.js 使用的主版本）。

## 發布版本

1. 檢視 `git log <last-tag>..HEAD`，在新版本與日期之下撰寫 changelog 條目，並在其上方放一個全新的空 `[Unreleased]` 區段；條目規則見 [release playbook](../../playbooks/release.md)（英文）。
2. 把操作者需執行的動作與 rollback 影響寫入該版本 changelog 的 `### Upgrade notes for X.Y.Z` 小節；breaking commit 需附 `BREAKING CHANGE:` footer。
3. 提升 `package.json` 的 `version`，commit、push，並等待 CI 通過。
4. 在該 commit 上建立標籤 `vX.Y.Z`，push 標籤並發布 GitHub Release。
