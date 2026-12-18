import { ButtonBuilder, ButtonStyle, TimestampStyles, type ContainerBuilder } from 'discord.js';

import { bindTranslator, type Translator } from '../../core/i18n';
import { splitDurationSeconds } from '../../core/scheduling';
import { EMBED_COLORS } from '../../infra/discord/presentation-colors';
import type {
  ClosedModerationVoteStatus,
  ModerationVote,
  ThreadBanVote,
} from '../../persistence/repositories/moderation-vote.repo';
import { rawTally, type VoteTally } from './ballots';
import { buildVoteCard, timeWithRelative } from './vote-card';
import { encodeId } from '../../infra/discord/custom-id';

const THREAD_VOTE_BUTTON = 'thread_vote';
type ThreadVoteAction = 'yes' | 'no' | 'cancel';

/**
 * How a closed vote ended; `reason` names why a passing vote was not enforced.
 * A passed vote carries `bannedUntil`, or none when the target already had a
 * permanent ban.
 */
export interface ThreadVoteResult extends VoteTally {
  readonly status: ClosedModerationVoteStatus;
  readonly reason?: string;
  readonly bannedUntil?: number;
}

const thresholdText = (t: ReturnType<typeof bindTranslator>, vote: ModerationVote): string => {
  const { threshold } = vote;
  if (threshold.mode === 'fixed')
    return t('replies:thread_vote.threshold_fixed', { threshold: threshold.required });
  return t(
    threshold.activeCapped
      ? 'replies:thread_vote.threshold_dynamic_capped'
      : 'replies:thread_vote.threshold_dynamic',
    {
      active: threshold.active ?? 0,
      ratio: threshold.ratioPercent ?? 0,
      threshold: threshold.required,
    },
  );
};

/** A ban length in words, e.g. "1 hour 30 minutes"; zero units are left out. */
const banDurationText = (t: ReturnType<typeof bindTranslator>, totalSeconds: number): string => {
  const { days, hours, minutes, seconds } = splitDurationSeconds(totalSeconds);
  return (
    [
      ['days', days],
      ['hours', hours],
      ['minutes', minutes],
      ['seconds', seconds],
    ] as const
  )
    .filter(([, count]) => count !== 0)
    .map(([unit, count]) => t(`replies:thread_vote.ban_${unit}`, { count }))
    .join(' ');
};

const resultText = (
  t: ReturnType<typeof bindTranslator>,
  vote: ModerationVote,
  result: ThreadVoteResult,
): string => {
  const target = `<@${vote.targetId}>`;
  if (result.status !== 'passed') return t(`replies:thread_vote.result_${result.status}`);
  if (result.bannedUntil === undefined)
    return t('replies:thread_vote.result_passed_permanent', { target });
  return t('replies:thread_vote.result_passed', {
    target,
    until: timeWithRelative(result.bannedUntil, TimestampStyles.LongDateShortTime),
  });
};

const button = (
  vote: ModerationVote,
  action: ThreadVoteAction,
  label: string,
  style: ButtonStyle,
  disabled: boolean,
): ButtonBuilder =>
  new ButtonBuilder()
    .setCustomId(encodeId(THREAD_VOTE_BUTTON, action, vote.id))
    .setLabel(label)
    .setStyle(style)
    .setDisabled(disabled);

const COLORS: Readonly<Record<ClosedModerationVoteStatus, number>> = {
  passed: EMBED_COLORS.success,
  failed: EMBED_COLORS.neutral,
  cancelled: EMBED_COLORS.neutral,
};

interface ThreadVoteCardOptions {
  /** `false` leaves the buttons out, for a result posted after the card was deleted. */
  readonly buttons?: boolean;
}

/**
 * The public vote card. An open card counts current ballots; a closed one
 * shows the valid ballots the judgement counted and disables its buttons.
 * Send it with `allowedMentions: { parse: [] }` so its mentions never ping.
 */
export const buildThreadVoteCard = (
  translator: Translator,
  vote: ThreadBanVote,
  result?: ThreadVoteResult,
  { buttons = true }: ThreadVoteCardOptions = {},
): ContainerBuilder => {
  const t = bindTranslator(translator);
  const tally = result ?? rawTally(vote);
  const status = result
    ? [
        resultText(t, vote, result),
        result.reason ? t(`replies:thread_vote.reason_${result.reason}`) : '',
      ]
        .filter(Boolean)
        .join('\n')
    : t('replies:thread_vote.rule', { threshold: vote.threshold.required });
  const closed = result !== undefined;
  return buildVoteCard({
    accent: result ? COLORS[result.status] : EMBED_COLORS.warning,
    title: t('replies:thread_vote.title'),
    status,
    facts: [
      [t('replies:thread_vote.field_target'), `<@${vote.targetId}>`],
      [t('replies:thread_vote.field_initiator'), `<@${vote.initiatorId}>`],
      [t('replies:thread_vote.field_deadline'), timeWithRelative(vote.endsAt)],
      [t('replies:thread_vote.field_ban_duration'), banDurationText(t, vote.banDurationSeconds)],
      [t('replies:thread_vote.field_threshold'), thresholdText(t, vote)],
    ],
    tally: `**${t(
      result ? 'replies:thread_vote.field_valid_votes' : 'replies:thread_vote.field_votes',
    )}** ${t('replies:thread_vote.votes', { yes: tally.yes, no: tally.no })}`,
    ...(buttons
      ? {
          buttons: [
            button(vote, 'yes', t('replies:thread_vote.button_yes'), ButtonStyle.Success, closed),
            button(vote, 'no', t('replies:thread_vote.button_no'), ButtonStyle.Danger, closed),
            button(
              vote,
              'cancel',
              t('replies:thread_vote.button_cancel'),
              ButtonStyle.Secondary,
              closed,
            ),
          ],
        }
      : {}),
  });
};
