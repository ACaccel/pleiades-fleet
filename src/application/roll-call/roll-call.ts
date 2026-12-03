/**
 * Button-based roll calls: post the list, let the called members check
 * in until a deadline or until closed, then mark who was absent. A roll
 * call taken from an activity records its attendance on the activity.
 *
 * A roll call follows the notification rule: a plain-text line holding
 * the mentions is the only message that pings (mobile push shows a
 * message's `content` but no Components V2 text), and the V2 card after
 * it pings nobody. The card's message ID keys the roll call, as its
 * buttons sit there.
 *
 * Shared by the roll-call command, the activity and roll-call buttons,
 * and the activity plugin's reboot path.
 */
import {
  ButtonStyle,
  ContainerBuilder,
  time,
  TimestampStyles,
  type Guild,
  type Message,
  type SendableChannels,
} from 'discord.js';

import { EMBED_COLORS } from '../../infra/discord/presentation-colors';
import {
  V2_MAX_TEXT_LENGTH,
  actionButton,
  divider,
  joinWithinLimit,
  sectionWithButton,
  textBlock,
  v2Edit,
  v2Message,
  v2TextLength,
  type V2TopLevelComponent,
} from '../../infra/discord/v2';
import { bindTranslator, withGuildContext, type BoundTranslate } from '../../core/i18n';
import { logError } from '../../core/logger';
import { retryWithBackoff } from '@core/retry';
import { JobManager } from '@core/scheduling';
import type { RollCallDoc } from '../../persistence/schemas/roll-call.schema';
import type { ScheduledCardDeps } from '../scheduled-card-deps';
import { recordAttendance } from '../activity/activity';
import { encodeId } from '../../infra/discord/custom-id';

export type RollCallDeps = ScheduledCardDeps<'rollCall' | 'activity'>;

/** Button custom IDs; `buttons/roll_call` routes on the second segment. */
const ROLL_CALL_BUTTON = {
  checkIn: encodeId('roll_call', 'checkin'),
  close: encodeId('roll_call', 'close'),
} as const;
const RETENTION_MS = 7 * 24 * 60 * 60_000;
const K = 'replies:roll_call';

const rollCallJobKey = (messageId: string): string => `roll-call:${messageId}`;

/** Card-refresher keys of roll-call cards; the plugin drops them by this prefix on shutdown. */
export const ROLL_CALL_CARD_PREFIX = 'roll-call-card:';
const rollCallCardKey = (messageId: string): string => `${ROLL_CALL_CARD_PREFIX}${messageId}`;

type RollCallView = Pick<
  RollCallDoc,
  'targets' | 'present' | 'closed' | 'deadline' | 'creator_id' | 'persona'
>;

const unix = (at: number): number => Math.floor(at / 1000);

/** The card with `list` as the check-in list text. */
const buildCard = (view: RollCallView, list: string, t: BoundTranslate): ContainerBuilder => {
  const present = new Set(view.present);
  const counts = t(view.closed ? `${K}.line_counts_closed` : `${K}.line_counts_open`, {
    present: present.size,
    total: view.targets.length,
    absent: view.targets.filter((id) => !present.has(id)).length,
  });
  const caller = t(`${K}.line_caller`, { caller: `<@${view.creator_id}>` });
  const deadline =
    typeof view.deadline === 'number'
      ? t(`${K}.line_deadline`, {
          time: `${time(unix(view.deadline), TimestampStyles.ShortTime)} (${time(unix(view.deadline), TimestampStyles.RelativeTime)})`,
        })
      : t(`${K}.line_no_deadline`);
  const card = new ContainerBuilder()
    .setAccentColor(view.closed ? EMBED_COLORS.neutral : EMBED_COLORS.info)
    .addTextDisplayComponents(
      textBlock(`## ${t(`${K}.title`, { persona: view.persona ?? '' })}`),
      textBlock(list),
    )
    .addSeparatorComponents(divider());
  if (view.closed) {
    return card.addTextDisplayComponents(
      textBlock(counts, caller),
      textBlock(`-# ${t(`${K}.footer_closed`)}`),
    );
  }
  return card.addSectionComponents(
    sectionWithButton(
      counts,
      actionButton(ROLL_CALL_BUTTON.checkIn, t(`${K}.button_check_in`), ButtonStyle.Success),
    ),
    sectionWithButton(
      [caller, deadline],
      actionButton(ROLL_CALL_BUTTON.close, t(`${K}.button_close`)),
    ),
  );
};

/**
 * The roll-call card for its current state: each called member once,
 * marked checked in or not, with the counts beside the check-in button.
 */
export const renderRollCall = (view: RollCallView, t: BoundTranslate): V2TopLevelComponent[] => {
  const present = new Set(view.present);
  // Measured around a one-character placeholder: a text display cannot be empty.
  const budget = V2_MAX_TEXT_LENGTH - (v2TextLength([buildCard(view, '-', t)]) - 1);
  const list = joinWithinLimit(
    view.targets.map((id) => `${present.has(id) ? '✅' : '⬜'} <@${id}>`),
    { maxLength: budget, more: (count) => t(`${K}.and_more`, { count }) },
  );
  return [buildCard(view, list, t)];
};

/** The pinging line: every called member and one sentence naming the caller and deadline. */
export const rollCallLine = (
  view: Pick<RollCallView, 'targets' | 'creator_id' | 'deadline'>,
  t: BoundTranslate,
): string => {
  const mentions = view.targets.map((id) => `<@${id}>`).join(' ');
  const caller = `<@${view.creator_id}>`;
  return typeof view.deadline === 'number'
    ? t(`${K}.call_line`, {
        mentions,
        caller,
        deadline: time(unix(view.deadline), TimestampStyles.RelativeTime),
      })
    : t(`${K}.call_line_no_deadline`, { mentions, caller });
};

/**
 * Re-render the card in place from the stored roll call. The edit clears
 * `content` and `embeds`, so a roll call posted as one message with pings
 * in its content converts to the card without pinging again.
 */
const refresh = async (
  deps: RollCallDeps,
  guild: Guild,
  messageId: string,
): Promise<RollCallDoc | undefined> => {
  const found = await deps.registry.getRepos(guild.id)?.rollCall.findByMessageId(messageId);
  if (found === undefined) return undefined;
  if (!found.ok) throw found.error;
  const doc = found.value;
  if (!doc) return undefined;
  try {
    const channel =
      guild.channels.cache.get(doc.channel_id) ??
      (await deps.client.channels.fetch(doc.channel_id).catch(() => null));
    if (channel?.isSendable()) {
      const message = await channel.messages.fetch(doc.message_id);
      await message.edit(v2Edit(renderRollCall(doc, bindTranslator(deps.translator))));
    }
  } catch (error) {
    logError(deps.logger, guild.id, error);
  }
  return doc;
};

/**
 * Close a roll call, mark absentees, and record attendance on its
 * activity. Safe to call twice; only the first call records.
 */
export const closeRollCall = async (
  deps: RollCallDeps,
  guildId: string,
  messageId: string,
  now: number = Date.now(),
): Promise<boolean> => {
  new JobManager(deps.jobMap, deps.logger).cancel(rollCallJobKey(messageId));
  const repos = deps.registry.getRepos(guildId);
  const guild = deps.client.guilds.cache.get(guildId);
  if (!repos || !guild) return false;
  const closed = await repos.rollCall.close(messageId, new Date(now + RETENTION_MS));
  if (!closed.ok) throw closed.error;
  // After any redraw in flight and instead of any pending one, so the
  // closed card is the last edit.
  const doc = await deps.cardRefresher.settle(rollCallCardKey(messageId), () =>
    refresh(deps, guild, messageId),
  );
  if (!doc) return false;
  if (closed.value && doc.activity_id) {
    await recordAttendance(deps, guildId, doc.activity_id, doc.present, doc.targets.length, now);
  }
  return closed.value;
};

const scheduleClose = (deps: RollCallDeps, guildId: string, doc: RollCallDoc): void => {
  if (typeof doc.deadline !== 'number') return;
  const run = (): void => {
    void closeRollCall(deps, guildId, doc.message_id).catch((error: unknown) =>
      logError(deps.logger, guildId, error),
    );
  };
  if (doc.deadline <= Date.now()) run();
  else
    new JobManager(deps.jobMap, deps.logger).schedule(
      rollCallJobKey(doc.message_id),
      new Date(doc.deadline),
      run,
    );
};

interface StartRollCallArgs {
  readonly guild: Guild;
  readonly channel: SendableChannels;
  readonly creatorId: string;
  readonly targets: readonly string[];
  readonly persona: string;
  readonly activityId?: string;
  readonly deadline?: number;
}

/**
 * Post a roll call: the line that pings each called member once, then the
 * card. A card that cannot be sent withdraws the line, and a record that
 * cannot be stored withdraws both.
 */
export const startRollCall = async (
  deps: RollCallDeps,
  args: StartRollCallArgs,
): Promise<'started' | 'no_db'> => {
  const repos = deps.registry.getRepos(args.guild.id);
  if (!repos) return 'no_db';
  const t = bindTranslator(deps.translator);
  const view = {
    targets: [...args.targets],
    present: [],
    closed: false,
    creator_id: args.creatorId,
    persona: args.persona,
    ...(args.deadline === undefined ? {} : { deadline: args.deadline }),
  };
  const line = await args.channel.send({
    content: rollCallLine(view, t),
    allowedMentions: { parse: [], users: [...args.targets] },
  });
  let card: Message;
  try {
    card = await args.channel.send(v2Message(renderRollCall(view, t)));
  } catch (error) {
    await line.delete().catch(() => undefined);
    throw error;
  }
  const created = await repos.rollCall.create({
    message_id: card.id,
    line_message_id: line.id,
    channel_id: args.channel.id,
    creator_id: args.creatorId,
    persona: args.persona,
    targets: args.targets,
    ...(args.activityId === undefined ? {} : { activity_id: args.activityId }),
    ...(args.deadline === undefined ? {} : { deadline: args.deadline }),
  });
  if (!created.ok) {
    await Promise.all([card.delete().catch(() => undefined), line.delete().catch(() => undefined)]);
    throw created.error;
  }
  scheduleClose(deps, args.guild.id, created.value);
  return 'started';
};

export type CheckInOutcome = 'checked_in' | 'already' | 'not_called' | 'closed' | 'not_found';

/** Check `userId` in and schedule a coalesced redraw of the list. */
export const checkIn = async (
  deps: RollCallDeps,
  guildId: string,
  messageId: string,
  userId: string,
): Promise<CheckInOutcome> => {
  const repos = deps.registry.getRepos(guildId);
  const guild = deps.client.guilds.cache.get(guildId);
  if (!repos || !guild) return 'not_found';
  const changed = await repos.rollCall.checkIn(messageId, userId);
  if (!changed.ok) throw changed.error;
  if (changed.value) {
    deps.cardRefresher.request(rollCallCardKey(messageId), async () => {
      await refresh(deps, guild, messageId).catch((error: unknown) =>
        logError(deps.logger, guildId, error),
      );
    });
    return 'checked_in';
  }
  const found = await repos.rollCall.findByMessageId(messageId);
  if (!found.ok) throw found.error;
  const doc = found.value;
  if (!doc) return 'not_found';
  if (doc.closed) return 'closed';
  return doc.targets.includes(userId) ? 'already' : 'not_called';
};

/**
 * Reschedule open roll calls' deadlines after a restart or a guild database
 * recovery. A deadline that passed while the bot was down closes the roll
 * call now, which also records its attendance on the activity.
 */
export const rebootRollCalls = async (
  deps: RollCallDeps,
  recoveredGuildId?: string,
): Promise<void> => {
  const guildIds =
    recoveredGuildId === undefined ? deps.registry.listGuildIds() : [recoveredGuildId];
  await Promise.all(
    guildIds.map((guildId) =>
      withGuildContext(deps.translator, guildId, async () => {
        const repos = deps.registry.getRepos(guildId);
        if (!repos) return;
        try {
          const open = await retryWithBackoff(async () => {
            const result = await repos.rollCall.listOpen();
            if (!result.ok) throw result.error;
            return result.value;
          });
          for (const doc of open) scheduleClose(deps, guildId, doc);
        } catch (error) {
          logError(deps.logger, guildId, error);
        }
      }),
    ),
  );
};
