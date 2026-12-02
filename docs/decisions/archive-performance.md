English | [繁體中文](archive-performance.zh-TW.md)

# Decision: archive performance

Measured with the [archive benchmarks](../../tools/archive-benchmark/README.md) on
synthetic data (2026-10); the full reports are in this file's Git history.

## Decisions

| Area                 | Decision                                                                                                                                                           | Evidence                                                                 |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------ |
| Full backup order    | Scan sources largest first by estimated requests; periodic passes keep discovery order                                                                             | Full rescan 42.8 s → 27.2 s (−36%)                                       |
| Reaction lane        | Reserve 256 KiB per reaction read instead of the 4 MiB page maximum                                                                                                | Concurrency 8: 52.3 s → 27.1 s                                           |
| Throughput hardening | Whole-page writer turns, freshness-only updates, staged reaction writes, reuse of lists proven current, admission per route and channel, an independent inbox loop | Periodic pass 9.3 s → 1.4 s; full backup database commands 6,802 → 1,477 |
| Channel segmenting   | Rejected: segments of one channel share its REST queues                                                                                                            | 0–13% gain, not worth per-segment checkpoints                            |
| Statistics queries   | One `$facet` scan with an explicit index hint and 15-minute UTC buckets                                                                                            | 200k-message overview 2.48 s → 1.42 s                                    |
| CPU workers          | Not adopted: startup cost and memory outweigh warm-stage gains                                                                                                     | +1.2–2.0 s startup; RSS 654 → 1139 MiB at two workers                    |

## Limits

Mock REST transports do not reproduce Discord's route and global limits, and the
host's other workloads were not controlled. Re-measure before relying on these
numbers for production capacity.
