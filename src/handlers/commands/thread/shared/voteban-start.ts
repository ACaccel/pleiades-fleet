import { randomBytes } from 'node:crypto';
import { PermissionFlagsBits, type ThreadChannel } from 'discord.js';
import type { BaseBot } from '@bot';
import { logError } from '@core/logger';
import { unwrap } from '@core/result';
import { guildSettingsSchema, type GuildSettings } from '@core/guild-settings';
import type { ModerationVoteDeps } from '../../../../application/moderation-vote/deps';
import {
  countActiveAuthors,
  requiredVotes,
} from '../../../../application/moderation-vote/threshold';
import { fetchCurrentMember } from '../../../../application/moderation-vote/ballots';
import {
  THREAD_VOTE_BOT_PERMISSIONS,
  THREAD_VOTE_FAILURE_COOLDOWN_MS,
  threadVoteTargetRefusal,
} from '../../../../application/moderation-vote/thread-vote';
import type {
  ModerationVoteThreshold,
  NewModerationVote,
} from '../../../../persistence/repositories/moderation-vote.repo';
import type { ThreadModerationRepo } from '../../../../persistence/repositories/thread-moderation.repo';
import { ThreadManagementError } from '../../../thread-shared/management-common';

/** Thread votes count authors active in the thread over this window. */
const ACTIVITY_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/** The saved thread-vote preferences, or the schema defaults on a bot without settings. */
export const threadVotePreferences = (
  bot: BaseBot,
  guildId: string,
): GuildSettings['threadVote'] => {
  if (!bot.guildSettings) return guildSettingsSchema.shape.threadVote.parse(undefined);
  const current = bot.guildSettings.get(guildId)?.settings.threadVote;
  if (!current) throw new ThreadManagementError('unavailable');
  // Copy so a running vote keeps its starting parameters after later saves.
  return structuredClone(current);
};

const threadVoteThreshold = async (
  thread: ThreadChannel,
  preferences: GuildSettings['threadVote'],
  excluded: ReadonlySet<string>,
  now: number,
): Promise<ModerationVoteThreshold> => {
  if (preferences.thresholdMode === 'fixed')
    return { mode: 'fixed', required: preferences.threshold };
  const active = await countActiveAuthors(thread, now - ACTIVITY_WINDOW_MS, excluded);
  return {
    mode: 'dynamic',
    required: requiredVotes(
      'dynamic',
      preferences.threshold,
      preferences.activeRatioPercent,
      active.count,
    ),
    active: active.count,
    activeCapped: active.capped,
    ratioPercent: preferences.activeRatioPercent,
  };
};

interface ThreadVoteRequest {
  readonly deps: ModerationVoteDeps;
  readonly repo: ThreadModerationRepo;
  readonly thread: ThreadChannel;
  readonly initiatorId: string;
  readonly targetId: string;
  readonly preferences: GuildSettings['threadVote'];
  readonly hasRecentFailure: (since: number) => Promise<boolean>;
  readonly now: number;
}

/** Check every start rule and fix the threshold; throws the reply key on refusal. */
export const prepareThreadVote = async ({
  deps,
  repo,
  thread,
  initiatorId,
  targetId,
  preferences,
  hasRecentFailure,
  now,
}: ThreadVoteRequest): Promise<Extract<NewModerationVote, { readonly kind: 'thread_ban' }>> => {
  if (targetId === initiatorId) throw new ThreadManagementError('voteban_self');
  const initiator = await fetchCurrentMember(thread.guild, initiatorId);
  if (!initiator || !thread.permissionsFor(initiator)?.has(PermissionFlagsBits.ViewChannel))
    throw new ThreadManagementError('voteban_no_access');
  if (unwrap(await repo.isBlocked(deps.botId, thread.id, initiatorId, now)))
    throw new ThreadManagementError('blocked');
  const refusal = await threadVoteTargetRefusal(deps, repo, thread, targetId, now);
  if (refusal) throw new ThreadManagementError(refusal);
  const me = await thread.guild.members.fetchMe();
  if (
    !thread
      .permissionsFor(me)
      ?.has([...THREAD_VOTE_BOT_PERMISSIONS, PermissionFlagsBits.SendMessagesInThreads])
  )
    throw new ThreadManagementError('voteban_missing_permissions');
  if (await hasRecentFailure(now - THREAD_VOTE_FAILURE_COOLDOWN_MS))
    throw new ThreadManagementError('voteban_cooldown');
  const blocked = unwrap(await repo.listBlocked(deps.botId, thread.id, now)).map(
    (entry) => entry.userId,
  );
  let threshold: ModerationVoteThreshold;
  try {
    threshold = await threadVoteThreshold(
      thread,
      preferences,
      new Set([targetId, ...blocked]),
      now,
    );
  } catch (error: unknown) {
    // The threshold is never guessed: without the activity count, no vote starts.
    logError(deps.logger, thread.guildId, error);
    throw new ThreadManagementError('voteban_activity_unavailable');
  }
  return {
    id: randomBytes(12).toString('hex'),
    botId: deps.botId,
    guildId: thread.guildId,
    channelId: thread.id,
    kind: 'thread_ban',
    targetId,
    initiatorId,
    threshold,
    voterRoleIds: [...preferences.voterRoleIds],
    banDurationSeconds: preferences.banDurationSeconds,
    endsAt: now + preferences.voteWindowMinutes * 60 * 1000,
    createdAt: now,
  };
};
