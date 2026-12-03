# Message archive

msg-archive's runtime. Operators: [guide](../../../docs/guides/message-archive.md);
ownership: [architecture](../../../docs/architecture.md#message-archive-ownership);
domain contracts: `src/core/archive/`; control and panels: `src/application/archive/`.

## Ownership

- msg-archive is the only writer. `buildArchiveWriterRepos` refuses a connection
  without msg-archive ownership; other bots get read-only repositories only.
- Takeover waits until the previous owner is proven stopped (its owner ID pins the boot
  and process start, so a reboot or a reused PID counts); never delete an active lease.
- `/archive` handlers enqueue jobs and read status through the control service and
  never write archive data. The worker may edit only a backup's own panel and must
  leave an open gap-details page alone; worker and handler edits of one message
  share an in-process lock.

## Control plane

- Every `/archive` command and button rechecks the `admin` list, `backup_server`,
  the debug channel and msg-archive ownership, and rejects privately without
  changing the shared panel. The command has no default member permission.
- Only starting a full backup asks for confirmation; the confirmation is bound to
  operator, channel and message, expires after five minutes, persists, and a replay
  returns the existing job.
- Panels render in the application layer from durable job, run, schedule and channel
  records. They never show message bodies, raw errors, membership lists or signed URLs.
- Host migration and unrelated cleanup stay in their own tools; no transactions
  (standalone MongoDB is supported).

## Message documents

- `messages` use schema version 3 ([`message.schema.ts`](../../persistence/schemas/message.schema.ts));
  `MessageDoc` is the writer's `ArchiveMessage`, pinned by compile-time checks. A
  normalizer change must keep the schema contract test passing.
- Each write merges an observation: stale observations only fill absent fields, a
  newer one replaces only the fields it carries, and an edit moves the previous
  content into the bounded `editHistory` in the same replacement.
- A deletion of an unseen message leaves a tombstone that later creates cannot revive.
  Readers skip documents without `author`.
- A message with an unknown author keeps only its identity until a REST read
  classifies it; its content never enters the inbox.

## Writes and concurrency

- Conditional writes combine an indexable native `_id` equality predicate with the
  complete current-image comparison. Verify candidate selection with MongoDB
  execution stats, not only small-fixture correctness.
- Snapshot batching flushes before repeated message identities, writes each message
  with its edit history in one replacement, verifies target images before
  checkpointing, and must pass partial-write and resume tests.
- Empty-reaction optimizations keep observation fencing before every write wave and
  remove old membership references in the snapshot write.
- Checkpoints acknowledge only completed pages and complete reaction generations. A
  single message's reaction failure marks only that message stale; failures that
  affect every message fail the page.

## Scans and jobs

- A full backup keeps its cutoff and its own per-channel checkpoints, separate from
  periodic ones, through stops and restarts. One queued or running backup per guild
  (partial unique index on `activeSlot`); a queued backup preempts a periodic pass at
  a safe boundary.
- A completed backup settles Gateway continuity against its first-start origin and
  completes with known gaps. Its terminal state is written before the work slot is
  released. Shutdown never writes a terminal state; the next boot resumes the job.
- Periodic scheduling, live capture and full backups stay separate: disabling the schedule never stops
  capture or a backup, and schedule updates are idempotent.
- Transient source failures retry from the checkpoint behind waiting sources, never holding a reader.
  Progress excludes restored work from recent throughput.
- Job and run records are pruned to the ten newest finished ones, never an active
  backup, the newest complete one or the newest resumable one.

## Capture and continuity

- Gateway events go to the durable `archive_inbox` before the capture call returns; each guild reduces its
  inbox in its own loop. History pages never wait for it.
- A Gateway gap (queue overflow, failed inbox write, closed shard) requires a full reconciliation, recorded
  durably before capture returns. Restarts and replaced sessions only bound an incremental rescan.
- Failed reconciliations are routed by typed error cause ([`inbox-failure.ts`](runtime/inbox-failure.ts));
  dead letters are rescanned by the next periodic run and reported as known gaps.

## Discord load

- The shared SDK REST manager owns retries and quotas; the owner scheduler adds fair admission across guilds
  and reserves live capacity. Admission allows one request per route and channel.
- While Discord's invalid-request count is high, background reads are capped; live capture and live message
  reads never are.
- History and reaction staging share a 128 MiB logical budget with a reserved reaction lane; oversized pages
  produce partial coverage, never a silent checkpoint.

## Benchmarks

Compare with the [isolated benchmarks](../../../tools/archive-benchmark/README.md), never production
messages; keep resources, durability, dataset and cache mode comparable. Adopted constraints:

- Full backups scan sources largest-first; periodic passes keep discovery order.
- The reaction lane reserves 256 KiB per reaction read, not the 4 MiB page maximum.
- Never segment one channel (segments share its REST queues); no CPU workers (startup and memory cost).
- Statistics use one `$facet` scan, an explicit index hint and 15-minute UTC buckets.
