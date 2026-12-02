[English](README.md) | 繁體中文

# 封存效能基準測試

針對封存 worker 端到端、歷史訊息 pipeline、REST admission、CPU normalization、repository 持久化、容量取樣、
進度發布與統計查詢的開發者 probe。它們只使用合成資料與用完即丟的資源；不接受資料庫 URI、Discord token、
操作者設定或任何正式環境輸入。

repair-service 基準測試（`run.ts`）與 durable enrichment 批次比較（`enrichment.ts`）量測的是一次性的 repair 工作流程，
該流程已停用；其記錄結果保留在[效能決策紀錄](../../docs/decisions/archive-performance.zh-TW.md)的 Git 歷史中。
面向操作者的工作流程記錄於[訊息封存指南](../../docs/guides/message-archive.zh-TW.md)。

## Pipeline、CPU 與發布 probe

請在同一台主機上依序執行，且每次都使用新的報告檔名：

```bash
node scripts/runtime.mjs exec ts-node tools/archive-benchmark/pipeline.ts /tmp/archive-pipeline.json
node scripts/runtime.mjs exec ts-node tools/archive-benchmark/rest.ts /tmp/archive-rest.json
node scripts/runtime.mjs exec ts-node tools/archive-benchmark/cpu.ts /tmp/archive-cpu.json
node scripts/runtime.mjs exec ts-node tools/archive-benchmark/cpu-persistence.ts /tmp/archive-cpu-db.json
node scripts/runtime.mjs exec ts-node tools/archive-benchmark/notifications.ts /tmp/archive-notifications.json
```

Pipeline probe 重用歷史測試的 transport 與實際的歷史 executor，在 concurrency 2/4/8 下比較 prefetch 關閉與開啟，
並驗證已 commit 的 ID 與已排空的 byte reservation 完全一致。其選用的共用 mock 配額為每秒 200 個請求；
它不會預測 Discord 各 route 的限制。REST probe 另行檢查各資源的互斥、guild 公平性，以及在已宣告的等待期間保留給 live 的 admission。
兩個 probe 都不會送出 HTTP 請求，也不會製造真正的 429。

CPU probe 以帶版本的 BSON 輸入、上限 4 MiB 的批次、完整的 snapshot 回覆與相同的輸出雜湊，比較 pool 為 0/1/2/4 的情況。
啟動時間另外回報。持久化 probe 包含真正的單機封存 repository，採用 majority/journaled 寫入，
且封存 schema 的 index 在計時前已建立。報告會記錄已安裝的 index。這些 worker 是實驗性質，並非已啟用的產品 worker，也不會取得憑證或資料庫 handle。

通知 probe 讓 normalization 與 snapshot 收集保持一致，交替啟用/停用發送，排除一組 warmup，並回報三次執行的中位數。
它使用實際的 notifier 與完整備份的面板 renderer，邏輯節奏為 5 秒，搭配隔離的 majority/journaled 進度寫入與 mock payload 編碼；
遠端 Discord 的延遲不在其結論範圍內。進行中的發布、retry、coalescing 與終止時的排空行為另有獨立測試。

採用決策記錄於[效能決策紀錄](../../docs/decisions/archive-performance.zh-TW.md)。

## Worker、重新觀察與儲存 probe

`worker.ts` 對由 `discord-fake.ts` 提供的合成語音頻道 guild，執行真正的 `ArchiveWorker`、repository 與用完即丟的
MongoDB 8.2.6（majority/journaled 寫入，0.25 GiB cache）。假的 REST owner 比照 `@discordjs/rest`：
同一 route 與頻道的請求依序執行，每個耗時 `--latency` 毫秒，不同 route 與頻道則平行執行。它不送出 HTTP。
此 probe 會 chdir 到空的暫存目錄，讓儲存監控的目錄走訪不納入量測。

```bash
node scripts/runtime.mjs exec ts-node --transpile-only tools/archive-benchmark/worker.ts /tmp/archive-worker.json
node scripts/runtime.mjs exec ts-node --transpile-only tools/archive-benchmark/worker.ts /tmp/archive-segments.json --scenario segments --concurrency 4
```

情境（`--scenario`，以逗號分隔）：`full` 確認並對空封存執行完整備份；`periodic` 執行下一輪定期掃描，其重疊視窗（`overlap_minutes: 1440`）會重訪每則訊息；
`live` 解碼 MESSAGE_CREATE 與 MESSAGE_REACTION_ADD 封包並排空它們；`segments` 把最大的頻道切成相鄰的 snowflake 範圍，
這些範圍共用其 SDK handler（`shared`）或各自獨立（`independent`），這是取消頻道分段（C9）的量測依據；
`rescan` 執行一次完整備份，再量測對已儲存封存的第二次備份，它會依已儲存的工作量排序來源。每個情境都會對照來源驗證已儲存的 reaction 清單。
大小：一個大頻道有 `--largest`（2000）則訊息，`--small-channels`（3）個小頻道各有 `--small`（300）則，
另有 `--reaction-rate`（0.1）、`--concurrency`（2）、`--runs`（3）、`--live-creates`（100）、`--live-reactions`（50）、`--segments`（`1,2,4`）。
`--largest-last` 讓大頻道最後才被發現，而非最先。`--channel-mutex` 恢復每個頻道一個 admission 資源，
`--discovery-order` 恢復依發現順序的完整備份，供比較。

`reobserve.ts` 對 20,000 則已儲存訊息，計時同一個受 fence 保護的 `observedAt` 寫入：一次以 replacement，一次以 100 份文件為一批的 bulk write 中的 `$set`，
再計時 repository 對相同重新觀察的批次路徑（`--count`、`--runs`）。`storage.ts` 在即時 MongoDB 資料目錄旁建立合成的靜態目錄樹（`--files`，100,000），
計時一次完整走訪與 stable/live 取樣器，並在取樣過期期間（`--max-age`，2000 ms；`--seconds`，20）每 25 毫秒量測小型 reservation 的延遲。

```bash
node scripts/runtime.mjs exec ts-node --transpile-only tools/archive-benchmark/reobserve.ts /tmp/archive-reobserve.json
node scripts/runtime.mjs exec ts-node --transpile-only tools/archive-benchmark/storage.ts /tmp/archive-storage.json
```

## 統計查詢 probe

`stats.ts` 量測支撐 `/traffic` 的唯讀 `ArchiveStatsRepo`。它把確定性的合成 guild（文字頻道、討論串、論壇貼文、偏斜的作者分布、回覆、提及、
含成員分塊的 reaction、自訂 emoji、貼圖、bot 與 interaction 紀錄）載入用完即丟的 MongoDB 8.2.6，然後針對 7、30 與 365 天的視窗，
計時總覽與成員 `activity` 查詢，以及 reaction 給出、application、emoji 與貼圖查詢（各一次 warmup 與三次正式量測，`$in` 清單包含所有可見頻道）：

```bash
node scripts/runtime.mjs exec ts-node --transpile-only tools/archive-benchmark/stats.ts /tmp/archive-stats.json --messages 1000000 --days 400
```

`--messages` 與 `--days` 決定資料集大小（訊息平均分布在這些天內）；`--cache-gb` 設定 WiredTiger cache（預設 1）。
查詢時間隨視窗內的訊息數成長，而非整個 collection 的大小，因為每個查詢都是對 `createdTimestamp` 的 index range。

### Reservation 回收比較

此比較只在第一個變體中停用 reservation 縮減。除此之外，兩個變體使用相同的 executor、合成 transport 與延遲的 page writer。
請在閒置的主機上依序執行；不會存取任何真實的 Discord 或資料庫。

```bash
node scripts/runtime.mjs exec ts-node --transpile-only -e '
const { ArchivePipelineBudget } = require("./src/plugins/message-backup/flow/pipeline");
const { runArchivePipelineProbe } = require("./test/helpers/archive-pipeline-probe");
const reserve = ArchivePipelineBudget.prototype.reserve;
(async () => {
  for (const reclaim of [false, true]) {
    ArchivePipelineBudget.prototype.reserve = async function (...args) {
      const release = await reserve.apply(this, args);
      if (!reclaim) release.shrink = () => undefined;
      return release;
    };
    const trials = [];
    for (let i = 0; i < 5; i++) trials.push(await runArchivePipelineProbe({
      concurrency: 8, prefetch: true, channels: 8, pages: 10,
      requestLatencyMs: 5, writeLatencyMs: 20, quotaIntervalMs: 0,
    }));
    console.log(JSON.stringify({ reclaim, trials }));
  }
  ArchivePipelineBudget.prototype.reserve = reserve;
})().catch(error => { console.error(error); process.exitCode = 1; });
'
```
