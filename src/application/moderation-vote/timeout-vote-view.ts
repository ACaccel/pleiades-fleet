/**
 * The `/vote timeout` vote card and its ping line.
 *
 * Following the notification rule, a vote that restricts its voters to
 * roles is announced by a plain-text line holding the role mentions (the
 * only message that pings, and the text a mobile push shows), then the
 * Components V2 card, which never pings.
 */
import {
  ButtonBuilder,
  ButtonStyle,
  type ContainerBuilder,
  type MessageMentionOptions,
} from 'discord.js';

import { bindTranslator, type Translator } from '../../core/i18n';
import { EMBED_COLORS } from '../../infra/discord/presentation-colors';
import type {
  ClosedModerationVoteStatus,
  ModerationVote,
} from '../../persistence/repositories/moderation-vote.repo';
import { rawTally, type VoteTally } from './ballots';
import type { AppliedPunishment } from './punish';
import { buildVoteCard, timeWithRelative } from './vote-card';
import { encodeId } from '../../infra/discord/custom-id';

const TIMEOUT_VOTE_BUTTON = 'ban_vote';

/** Why a closed `/vote timeout` vote applied no punishment, beyond falling short. */
type TimeoutVoteReason =
  'disabled' | 'expired' | 'target_ineligible' | 'timeout_refused' | 'judgement_failed';

/**
 * How a closed vote ended. A pass that punished the target carries the
 * `punishment` applied (a timeout or a message ban); one where neither
 * could apply carries `reason: 'timeout_refused'`.
 */
export interface TimeoutVoteResult extends VoteTally {
  readonly status: ClosedModerationVoteStatus;
  readonly reason?: TimeoutVoteReason;
  readonly punishment?: AppliedPunishment;
  /** Who pressed Cancel, for a vote cancelled by hand. */
  readonly cancelledBy?: string;
}

/**
 * The pass rule: at least `threshold` valid yes votes, as with the 👍
 * reactions this replaced, and more yes than no, so a tie fails.
 */
export const timeoutVotePasses = (tally: VoteTally, threshold: number): boolean =>
  tally.yes >= threshold && tally.yes > tally.no;

type Translate = ReturnType<typeof bindTranslator>;

const thresholdText = (t: Translate, vote: ModerationVote): string => {
  const { threshold } = vote;
  if (threshold.mode === 'fixed')
    return t('replies:ban_user.threshold_fixed', { threshold: threshold.required });
  return t(
    threshold.activeCapped
      ? 'replies:ban_user.threshold_dynamic_capped'
      : 'replies:ban_user.threshold_dynamic',
    {
      active: threshold.active ?? 0,
      ratio: threshold.ratioPercent ?? 0,
      threshold: threshold.required,
    },
  );
};

const durationText = (t: Translate, vote: ModerationVote): string =>
  t('replies:ban_user.duration_minutes', { count: vote.durationMinutes ?? 1 });

const resultText = (
  t: Translate,
  vote: ModerationVote,
  result: TimeoutVoteResult,
  persona: string,
): string => {
  const lines: string[] = [];
  if (result.status === 'passed' && result.punishment !== undefined) {
    lines.push(
      t(
        result.punishment.mode === 'timeout'
          ? 'replies:ban_user.result_passed'
          : 'replies:ban_user.result_passed_message_ban',
        {
          target: `<@${vote.targetId}>`,
          persona,
          duration: durationText(t, vote),
          until: timeWithRelative(result.punishment.until),
        },
      ),
    );
  } else {
    lines.push(
      t(
        result.status === 'passed'
          ? 'replies:ban_user.result_passed_unapplied'
          : `replies:ban_user.result_${result.status}`,
      ),
    );
  }
  if (result.reason) lines.push(t(`replies:ban_user.reason_${result.reason}`));
  if (result.cancelledBy)
    lines.push(t('replies:ban_user.cancelled_by', { user: `<@${result.cancelledBy}>` }));
  return lines.join('\n');
};

const COLORS: Readonly<Record<ClosedModerationVoteStatus, number>> = {
  passed: EMBED_COLORS.success,
  failed: EMBED_COLORS.neutral,
  cancelled: EMBED_COLORS.neutral,
};

const button = (
  vote: ModerationVote,
  action: 'yes' | 'no' | 'cancel',
  label: string,
  style: ButtonStyle,
  disabled: boolean,
): ButtonBuilder =>
  new ButtonBuilder()
    .setCustomId(encodeId(TIMEOUT_VOTE_BUTTON, action, vote.id))
    .setLabel(label)
    .setStyle(style)
    .setDisabled(disabled);

interface TimeoutVoteCardOptions {
  /** The bot's call to vote, shown under an open card. */
  readonly flavor?: string;
  /** How the result names this bot. */
  readonly persona?: string;
  /** `false` leaves the buttons out, for a result posted after the card was deleted. */
  readonly buttons?: boolean;
}

/**
 * The public `/vote timeout` card. An open card counts current ballots; a
 * closed one shows the valid ballots the judgement counted, the result
 * and its reason, with its buttons disabled. Send it with
 * `allowedMentions: { parse: [] }`; the ping is the line's job.
 */
export const buildTimeoutVoteCard = (
  translator: Translator,
  vote: ModerationVote,
  result?: TimeoutVoteResult,
  { flavor, persona = '', buttons = true }: TimeoutVoteCardOptions = {},
): ContainerBuilder => {
  const t = bindTranslator(translator);
  const tally = result ?? rawTally(vote);
  const closed = result !== undefined;
  const voters =
    vote.voterRoleIds.length > 0
      ? [...new Set(vote.voterRoleIds)].map((id) => `<@&${id}>`).join(' ')
      : t('replies:ban_user.voters_everyone');
  return buildVoteCard({
    accent: result ? COLORS[result.status] : EMBED_COLORS.warning,
    title: t('replies:ban_user.title'),
    status: result
      ? resultText(t, vote, result, persona)
      : t('replies:ban_user.rule', { threshold: vote.threshold.required }),
    facts: [
      [t('replies:ban_user.field_target'), `<@${vote.targetId}>`],
      [t('replies:ban_user.field_initiator'), `<@${vote.initiatorId}>`],
      [t('replies:ban_user.field_duration'), durationText(t, vote)],
      [t('replies:ban_user.field_deadline'), timeWithRelative(vote.endsAt)],
      [t('replies:ban_user.field_threshold'), thresholdText(t, vote)],
      [t('replies:ban_user.field_voters'), voters],
    ],
    tally: `**${t(
      result ? 'replies:ban_user.field_valid_votes' : 'replies:ban_user.field_votes',
    )}** ${t('replies:ban_user.votes', { yes: tally.yes, no: tally.no })}`,
    ...(buttons
      ? {
          buttons: [
            button(vote, 'yes', t('replies:ban_user.button_yes'), ButtonStyle.Success, closed),
            button(vote, 'no', t('replies:ban_user.button_no'), ButtonStyle.Danger, closed),
            button(
              vote,
              'cancel',
              t('replies:ban_user.button_cancel'),
              ButtonStyle.Secondary,
              closed,
            ),
          ],
        }
      : {}),
    ...(flavor && !closed ? { footer: flavor } : {}),
  });
};

/**
 * The ping line sent before the card, or `undefined` when every member
 * may vote and nobody is pinged. Only the voter roles may ping; the
 * member mentions in it resolve to names without notifying anyone.
 */
export const buildTimeoutVoteLine = (
  translator: Translator,
  vote: ModerationVote,
): { content: string; allowedMentions: MessageMentionOptions } | undefined => {
  const roles = [...new Set(vote.voterRoleIds)];
  if (roles.length === 0) return undefined;
  const t = bindTranslator(translator);
  return {
    content: t('replies:ban_user.vote_line', {
      roles: roles.map((id) => `<@&${id}>`).join(' '),
      initiator: `<@${vote.initiatorId}>`,
      target: `<@${vote.targetId}>`,
      duration: durationText(t, vote),
      seconds: Math.round((vote.endsAt - vote.createdAt) / 1000),
    }),
    allowedMentions: { parse: [], roles },
  };
};
