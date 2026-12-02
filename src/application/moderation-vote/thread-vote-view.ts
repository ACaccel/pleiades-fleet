import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  time,
  TimestampStyles,
  type MessageCreateOptions,
} from 'discord.js';

import { bindTranslator, type Translator } from '../../core/i18n';
import { EMBED_COLORS } from '../../infra/discord/presentation-colors';
import type {
  ClosedModerationVoteStatus,
  ModerationVote,
} from '../../persistence/repositories/moderation-vote.repo';

const THREAD_VOTE_BUTTON = 'thread_vote';
type ThreadVoteAction = 'yes' | 'no' | 'cancel';

export interface ThreadVoteTally {
  readonly yes: number;
  readonly no: number;
}

/**
 * How a closed vote ended; `reason` names why a passing vote was not enforced.
 * A passed vote carries `bannedUntil`, or none when the target already had a
 * permanent ban.
 */
export interface ThreadVoteResult extends ThreadVoteTally {
  readonly status: ClosedModerationVoteStatus;
  readonly reason?: string;
  readonly bannedUntil?: number;
}

/** Votes stored before the ban duration setting existed ban for this long. */
const LEGACY_BAN_DURATION_HOURS = 24;

/** How many hours a pass of this vote bans the target. */
export const threadVoteBanHours = (vote: Pick<ModerationVote, 'banDurationHours'>): number =>
  vote.banDurationHours ?? LEGACY_BAN_DURATION_HOURS;

export const rawTally = (vote: Pick<ModerationVote, 'ballots'>): ThreadVoteTally => {
  const choices = Object.values(vote.ballots ?? {});
  return {
    yes: choices.filter((choice) => choice === 'yes').length,
    no: choices.filter((choice) => choice === 'no').length,
  };
};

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

const resultText = (
  t: ReturnType<typeof bindTranslator>,
  vote: ModerationVote,
  result: ThreadVoteResult,
): string => {
  const target = `<@${vote.targetId}>`;
  if (result.status !== 'passed') return t(`replies:thread_vote.result_${result.status}`);
  if (result.bannedUntil === undefined)
    return t('replies:thread_vote.result_passed_permanent', { target });
  const until = new Date(result.bannedUntil);
  return t('replies:thread_vote.result_passed', {
    target,
    until: `${time(until, TimestampStyles.LongDateShortTime)} (${time(until, TimestampStyles.RelativeTime)})`,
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
    .setCustomId(`${THREAD_VOTE_BUTTON}|${action}|${vote.id}`)
    .setLabel(label)
    .setStyle(style)
    .setDisabled(disabled);

const COLORS: Readonly<Record<ClosedModerationVoteStatus, number>> = {
  passed: EMBED_COLORS.success,
  failed: EMBED_COLORS.neutral,
  cancelled: EMBED_COLORS.neutral,
};

/**
 * The public vote card. An open card counts current ballots; a closed one
 * shows the valid ballots the judgement counted and disables its buttons.
 * Mentions in it never ping.
 */
export const buildThreadVoteMessage = (
  translator: Translator | undefined,
  vote: ModerationVote,
  result?: ThreadVoteResult,
): Pick<MessageCreateOptions, 'embeds' | 'components' | 'allowedMentions'> => {
  const t = bindTranslator(translator);
  const tally = result ?? rawTally(vote);
  const deadline = new Date(vote.endsAt);
  const status = result
    ? [
        resultText(t, vote, result),
        result.reason ? t(`replies:thread_vote.reason_${result.reason}`) : '',
      ]
        .filter(Boolean)
        .join('\n')
    : t('replies:thread_vote.rule', { threshold: vote.threshold.required });
  const embed = new EmbedBuilder()
    .setTitle(t('replies:thread_vote.title'))
    .setDescription(status)
    .addFields(
      { name: t('replies:thread_vote.field_target'), value: `<@${vote.targetId}>`, inline: true },
      {
        name: t('replies:thread_vote.field_initiator'),
        value: `<@${vote.initiatorId}>`,
        inline: true,
      },
      {
        name: t('replies:thread_vote.field_deadline'),
        value: `${time(deadline, TimestampStyles.ShortTime)} (${time(deadline, TimestampStyles.RelativeTime)})`,
        inline: true,
      },
      {
        name: t('replies:thread_vote.field_ban_duration'),
        value: t('replies:thread_vote.ban_duration', { count: threadVoteBanHours(vote) }),
      },
      { name: t('replies:thread_vote.field_threshold'), value: thresholdText(t, vote) },
      {
        name: t(
          result ? 'replies:thread_vote.field_valid_votes' : 'replies:thread_vote.field_votes',
        ),
        value: t('replies:thread_vote.votes', { yes: tally.yes, no: tally.no }),
      },
    )
    .setColor(result ? COLORS[result.status] : EMBED_COLORS.warning);
  const closed = result !== undefined;
  return {
    embeds: [embed],
    components: [
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        button(vote, 'yes', t('replies:thread_vote.button_yes'), ButtonStyle.Success, closed),
        button(vote, 'no', t('replies:thread_vote.button_no'), ButtonStyle.Danger, closed),
        button(
          vote,
          'cancel',
          t('replies:thread_vote.button_cancel'),
          ButtonStyle.Secondary,
          closed,
        ),
      ),
    ],
    allowedMentions: { parse: [] },
  };
};
