/**
 * Moderation vote lifecycle shared by `/vote timeout`, its components and the
 * recovery plugin: schedule a persisted vote's judgement, settle it at most
 * once, and reschedule every open vote after a restart.
 */
import { randomBytes } from 'node:crypto';
import { withGuildContext } from '../../core/i18n';
import { logError } from '../../core/logger';
import { unwrap } from '../../core/result';
import { retryWithBackoff } from '../../core/retry';
import { JobManager } from '../../core/scheduling';
import type {
  ClosedModerationVoteStatus,
  ModerationVote,
  ModerationVoteRepo,
} from '../../persistence/repositories/moderation-vote.repo';
import { nowOf, type ModerationVoteDeps } from './deps';
import { settleThreadVote } from './thread-vote';
import { settleTimeoutVote } from './timeout-vote';

export const moderationVoteJobKey = (voteId: string): string => `moderation-vote:${voteId}`;

/**
 * Marks the votes this process claims for judgement, so recovery can tell a
 * judgement in progress from one a restart interrupted.
 */
const PROCESS_ID = randomBytes(12).toString('hex');

const judge = (
  deps: ModerationVoteDeps,
  vote: ModerationVote,
  now: number,
): Promise<ClosedModerationVoteStatus> => {
  return vote.kind === 'timeout'
    ? settleTimeoutVote(deps, vote, now)
    : settleThreadVote(deps, vote);
};

/**
 * Judge a vote whose deadline has passed. The `open` to `judging` switch is
 * atomic, so a timer and a restart recovery racing for the same vote judge
 * it once. A judgement failure still closes the vote as cancelled.
 */
export const settleModerationVote = async (
  deps: ModerationVoteDeps,
  guildId: string,
  voteId: string,
): Promise<void> => {
  deps.jobMap.delete(moderationVoteJobKey(voteId));
  const repo = deps.registry.getRepos(guildId)?.moderationVote;
  if (!repo) throw new Error('Moderation vote repository unavailable');
  const vote = unwrap(await repo.beginJudging(deps.botId, voteId, PROCESS_ID));
  if (!vote) return;
  let status: ClosedModerationVoteStatus = 'cancelled';
  try {
    status = await judge(deps, vote, nowOf(deps));
  } finally {
    // A vote left in `judging` keeps its lock, so closing is retried before giving up.
    await retryWithBackoff(async () =>
      unwrap(await repo.close(deps.botId, voteId, 'judging', status, nowOf(deps))),
    ).catch((error: unknown) => logError(deps.logger, guildId, error));
  }
};

/** Run the judgement at the deadline, or now when the deadline already passed. */
export const scheduleModerationVote = (
  deps: ModerationVoteDeps,
  vote: Pick<ModerationVote, 'id' | 'guildId' | 'endsAt'>,
): void => {
  const jobs = new JobManager(deps.jobMap, deps.logger);
  const key = moderationVoteJobKey(vote.id);
  jobs.cancel(key);
  const run = (): Promise<void> => settleModerationVote(deps, vote.guildId, vote.id);
  if (vote.endsAt <= nowOf(deps)) {
    void run().catch((error: unknown) => logError(deps.logger, vote.guildId, error));
    return;
  }
  jobs.schedule(key, new Date(vote.endsAt), run);
};

/**
 * Reschedule every open vote, for all guilds or the one whose database
 * recovered, and restore the `/vote timeout` punishments still in force. Votes a
 * restart interrupted mid-judgement are reopened first, so they are judged
 * again instead of holding their lock until purged.
 */
export const rebootModerationVotes = async (
  deps: ModerationVoteDeps,
  recoveredGuildId?: string,
): Promise<void> => {
  const guildIds =
    recoveredGuildId === undefined ? deps.registry.listGuildIds() : [recoveredGuildId];
  await Promise.all(
    guildIds.map((guildId) =>
      withGuildContext(deps.translator, guildId, async () => {
        const repo = deps.registry.getRepos(guildId)?.moderationVote;
        if (!repo) return;
        // Independent steps: a failed punishment read must not leave open votes unjudged.
        await Promise.all([
          (async () => {
            await retryWithBackoff(async () =>
              unwrap(await repo.reopenInterrupted(deps.botId, PROCESS_ID)),
            );
            const votes = await retryWithBackoff(async () =>
              unwrap(await repo.listOpen(deps.botId)),
            );
            for (const vote of votes) scheduleModerationVote(deps, vote);
          })().catch((error: unknown) => logError(deps.logger, guildId, error)),
          restorePunishments(deps, guildId, repo).catch((error: unknown) =>
            logError(deps.logger, guildId, error),
          ),
        ]);
      }),
    ),
  );
};

/** Re-enter the punishments of passed `/vote timeout` votes still in force into the index. */
const restorePunishments = async (
  deps: ModerationVoteDeps,
  guildId: string,
  repo: ModerationVoteRepo,
): Promise<void> => {
  const punishing = await retryWithBackoff(async () =>
    unwrap(await repo.listPunishing(deps.botId, nowOf(deps))),
  );
  for (const { targetId, punishment } of punishing) {
    if (punishment) deps.punishments.add({ guildId, userId: targetId, ...punishment });
  }
};

/** Cancel an open vote before judgement; `false` when it already closed. */
export const cancelModerationVote = async (
  deps: ModerationVoteDeps,
  vote: Pick<ModerationVote, 'id' | 'guildId'>,
): Promise<boolean> => {
  const repo = deps.registry.getRepos(vote.guildId)?.moderationVote;
  if (!repo) throw new Error('Moderation vote repository unavailable');
  const closed = unwrap(await repo.close(deps.botId, vote.id, 'open', 'cancelled', nowOf(deps)));
  if (closed) new JobManager(deps.jobMap, deps.logger).cancel(moderationVoteJobKey(vote.id));
  return closed;
};
