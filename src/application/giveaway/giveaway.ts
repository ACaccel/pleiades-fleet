/**
 * Giveaway announcement, scheduling and reboot service.
 *
 * Shared by the giveaway plugin (job reboot) and the slash-command
 * handlers, which may not import each other; both reach it here in the
 * application layer. The surface takes a typed {@link GiveawayDeps} bundle rather
 * than the whole `BaseBot`: the plugin resolves it through the IoC
 * container (`ctx.resolve(...)`), and the handlers build it from their
 * `BaseBot` reference (`src/handlers/scheduled-deps.ts`).
 */
import { randomInt } from 'node:crypto';

import type { Guild, GuildMember, Channel, Message } from 'discord.js';

import type { ScheduledCardDeps } from '../scheduled-card-deps';
import { bindTranslator, withGuildContext } from '../../core/i18n';
import { logError } from '../../core/logger';
import { isUnknownChannelError, isUnknownMessageError } from '../../infra/discord/unknown-resource';
import { v2Edit, v2Message } from '../../infra/discord/v2';
import type { GiveawayDoc } from '../../persistence/schemas/giveaway.schema';
import { renderGiveaway, type GiveawayCardState } from './giveaway-view';

import { retryWithBackoff } from '@core/retry';
import { JobManager } from '@core/scheduling';
import { opsRecoveryFailedMessage } from '../ops/status-notice';

export type GiveawayDeps = ScheduledCardDeps<'giveaway'>;

export const giveawayJobKey = (message_id: string): string => `giveaway:${message_id}`;

/** Card-refresher keys of giveaway cards; the plugin drops them by this prefix on shutdown. */
export const GIVEAWAY_CARD_PREFIX = 'giveaway-card:';
const giveawayCardKey = (message_id: string): string => `${GIVEAWAY_CARD_PREFIX}${message_id}`;

/**
 * Outcome of {@link scheduleGiveaway} — the deferred draw that runs when
 * a giveaway's deadline arrives. Every non-`completed` variant names a
 * precondition that failed, so callers log a stable status instead of an
 * English sentence.
 */
type ScheduleGiveawayOutcome =
  | { readonly status: 'completed' }
  /** Discord could not confirm who is still a member; nothing was drawn. */
  | { readonly status: 'entrants_unavailable'; readonly endTime: number }
  /**
   * Discord failed to return the channel or the card for a reason other than
   * its deletion (outage, rate limit, lost access); nothing was drawn.
   */
  | { readonly status: 'discord_unavailable'; readonly error: unknown; readonly endTime: number }
  | { readonly status: 'guild_not_found' }
  | { readonly status: 'no_db' }
  | { readonly status: 'giveaway_not_found' }
  | { readonly status: 'channel_not_found' }
  | { readonly status: 'message_not_found' };

/**
 * Outcome of {@link deleteGiveaway}; the handler maps each variant to an
 * i18n key so no raw English reason reaches a localised reply.
 */
type DeleteGiveawayOutcome =
  | { readonly status: 'deleted' }
  | { readonly status: 'guild_not_found' }
  | { readonly status: 'no_db' }
  | { readonly status: 'giveaway_not_found' }
  | { readonly status: 'forbidden' };

/**
 * Post the giveaway card and return its message ID, or `null` when the
 * channel cannot take messages. Members enter with the card's button.
 */
export const giveawayAnnouncement = async (
  channel: Channel,
  prize: string,
  prize_owner_id: string,
  winner_num: number,
  end_time_date: Date,
  description: string,
  deps: GiveawayDeps,
): Promise<string | null> => {
  if (!channel.isSendable()) return null;
  const message = await channel.send(
    v2Message(
      renderGiveaway(
        {
          prize,
          prize_owner_id,
          winner_num,
          end_time: end_time_date.getTime(),
          description,
          participants: [],
        },
        { kind: 'open' },
        bindTranslator(deps.translator),
      ),
    ),
  );
  return message.id;
};

/**
 * The description a card shows. Giveaways posted as embeds before the
 * card did not store it, so it is read back from the embed's last field
 * (owner, winners, end time, notes), where `emptyValue` meant none.
 */
const descriptionOf = (
  record: Pick<GiveawayDoc, 'description'>,
  message: Pick<Message, 'embeds'>,
  emptyValue: string,
): string | undefined => {
  if (typeof record.description === 'string') return record.description;
  const notes = message.embeds[0]?.fields[3]?.value;
  return notes === undefined || notes === emptyValue ? undefined : notes;
};

/** Re-render the card from `record` in `state`; a legacy embed converts on this edit. */
const editCard = async (
  deps: GiveawayDeps,
  message: Message,
  record: GiveawayDoc,
  state: GiveawayCardState,
): Promise<void> => {
  const t = bindTranslator(deps.translator);
  const description = descriptionOf(record, message, t('replies:common.empty_value'));
  await message.edit(
    v2Edit(
      renderGiveaway(
        { ...record, ...(description === undefined ? {} : { description }) },
        state,
        t,
      ),
    ),
  );
};

export const findGiveaway = async (
  deps: GiveawayDeps,
  guild_id: string,
  message_id: string,
): Promise<boolean> => {
  const guild = deps.client.guilds.cache.get(guild_id);
  if (!guild) return false;
  const repos = deps.registry.getRepos(guild_id);
  if (!repos) return false;
  // Repo methods return Result<T, DatabaseError>. An `err` is
  // re-thrown so the caller's surrounding catch handles it.
  const result = await repos.giveaway.findByMessageId(message_id);
  if (!result.ok) throw result.error;
  return result.value !== undefined && result.value !== null;
};

export const scheduleGiveaway = async (
  deps: GiveawayDeps,
  guild_id: string,
  message_id: string,
): Promise<ScheduleGiveawayOutcome> => {
  const guild = deps.client.guilds.cache.get(guild_id);
  if (!guild) return { status: 'guild_not_found' };
  const repos = deps.registry.getRepos(guild_id);
  if (!repos) return { status: 'no_db' };

  // An `err` is re-thrown for the caller's surrounding catch.
  const giveawayResult = await repos.giveaway.findByMessageId(message_id);
  if (!giveawayResult.ok) throw giveawayResult.error;
  const giveaway = giveawayResult.value;
  if (!giveaway) return { status: 'giveaway_not_found' };
  // The saved announcement channel may be a thread or a channel that is not
  // in `guild.channels.cache` after a restart (threads in particular
  // are not all delivered on GUILD_CREATE). Fall back to an API fetch
  // so a persisted `channel_id` the cache cannot resolve does not
  // strand the winner draw on reboot. Only Discord's own "unknown" answers
  // count as gone, because the caller deletes the record on them.
  let giveawayChannel: Channel | null | undefined = guild.channels.cache.get(giveaway.channel_id);
  if (giveawayChannel === undefined) {
    try {
      giveawayChannel = await deps.client.channels.fetch(giveaway.channel_id);
    } catch (error) {
      if (!isUnknownChannelError(error)) {
        return { status: 'discord_unavailable', error, endTime: giveaway.end_time };
      }
      giveawayChannel = null;
    }
  }
  if (!giveawayChannel?.isSendable()) return { status: 'channel_not_found' };

  let message: Message;
  try {
    message = await giveawayChannel.messages.fetch(message_id);
  } catch (error) {
    if (isUnknownMessageError(error)) return { status: 'message_not_found' };
    if (isUnknownChannelError(error)) return { status: 'channel_not_found' };
    return { status: 'discord_unavailable', error, endTime: giveaway.end_time };
  }

  const participants = await eligibleMembers(guild, [...new Set(giveaway.participants ?? [])]);
  if (participants === null) return { status: 'entrants_unavailable', endTime: giveaway.end_time };
  const winners = drawWinners(participants, giveaway.winner_num);

  const t = bindTranslator(deps.translator);
  const resultContent =
    winners.length > 0
      ? t('replies:giveaway.result_with_winners', {
          prize: giveaway.prize,
          winners: winners.map((w) => `<@${w.id}>`).join('\n'),
          ownerId: giveaway.prize_owner_id,
        })
      : t('replies:giveaway.result_no_participants', { prize: giveaway.prize });
  // The prize is member-written; only the winners and the owner may be pinged.
  // An owner who entered can also win, and Discord rejects a repeated user ID.
  await giveawayChannel.send({
    content: resultContent,
    allowedMentions: {
      users:
        winners.length > 0
          ? [...new Set([...winners.map((w) => w.id), giveaway.prize_owner_id])]
          : [],
    },
  });

  await deps.cardRefresher
    .settle(giveawayCardKey(message_id), () =>
      editCard(deps, message, giveaway, { kind: 'ended', winners: winners.map((w) => w.id) }),
    )
    .catch((error: unknown) =>
      deps.logger.warn(
        { err: error, guildId: guild_id, messageId: message_id },
        'could not mark giveaway ended',
      ),
    );

  const deleteResult = await repos.giveaway.deleteByMessageId(message_id);
  if (!deleteResult.ok) throw deleteResult.error;
  new JobManager(deps.jobMap, deps.logger).cancel(giveawayJobKey(message_id));
  return { status: 'completed' };
};

/**
 * Cancel a giveaway: drop its job and record, and mark the announcement
 * cancelled so members stop entering. `canCancel` decides from the
 * record's owner whether the requester may cancel it.
 */
export const deleteGiveaway = async (
  deps: GiveawayDeps,
  guild_id: string,
  message_id: string,
  canCancel: (ownerId: string) => boolean = () => true,
): Promise<DeleteGiveawayOutcome> => {
  const guild = deps.client.guilds.cache.get(guild_id);
  if (!guild) return { status: 'guild_not_found' };
  const repos = deps.registry.getRepos(guild_id);
  if (!repos) return { status: 'no_db' };

  // An `err` is re-thrown for the caller's surrounding catch.
  const found = await repos.giveaway.findByMessageId(message_id);
  if (!found.ok) throw found.error;
  const giveaway = found.value;
  if (!giveaway) return { status: 'giveaway_not_found' };
  if (!canCancel(giveaway.prize_owner_id)) return { status: 'forbidden' };

  new JobManager(deps.jobMap, deps.logger).cancel(giveawayJobKey(message_id));
  const deleteResult = await repos.giveaway.deleteByMessageId(message_id);
  if (!deleteResult.ok) throw deleteResult.error;
  await markAnnouncementCancelled(deps, guild, giveaway);
  return { status: 'deleted' };
};

/** Best effort: a deleted announcement or channel leaves nothing to mark. */
const markAnnouncementCancelled = async (
  deps: GiveawayDeps,
  guild: Guild,
  giveaway: GiveawayDoc,
): Promise<void> => {
  try {
    await deps.cardRefresher.settle(giveawayCardKey(giveaway.message_id), async () => {
      const message = await fetchCard(deps, guild, giveaway);
      if (message === null) return;
      await editCard(deps, message, giveaway, { kind: 'cancelled' });
    });
  } catch (error) {
    deps.logger.warn(
      { err: error, guildId: guild.id, messageId: giveaway.message_id },
      'could not mark giveaway cancelled',
    );
  }
};

const fetchCard = async (
  deps: GiveawayDeps,
  guild: Guild,
  giveaway: Pick<GiveawayDoc, 'channel_id' | 'message_id'>,
): Promise<Message | null> => {
  const channel =
    guild.channels.cache.get(giveaway.channel_id) ??
    (await deps.client.channels.fetch(giveaway.channel_id));
  if (!channel?.isSendable()) return null;
  return channel.messages.fetch(giveaway.message_id);
};

/**
 * Redraw an open card from the stored record. A record that is gone or past
 * its end time belongs to the draw or the cancellation, which edit the card
 * themselves, so it is left alone.
 */
const redrawOpenCard = async (
  deps: GiveawayDeps,
  guildId: string,
  messageId: string,
): Promise<void> => {
  const repos = deps.registry.getRepos(guildId);
  const guild = deps.client.guilds.cache.get(guildId);
  if (!repos || !guild) return;
  const latest = await repos.giveaway.findByMessageId(messageId);
  if (!latest.ok) throw latest.error;
  const record = latest.value;
  if (!record || record.end_time <= Date.now()) return;
  const message = await fetchCard(deps, guild, record);
  if (message !== null) await editCard(deps, message, record, { kind: 'open' });
};

type GiveawayEntryOutcome = 'entered' | 'withdrawn' | 'ended';

/**
 * The entry button: enter `userId`, or withdraw them if they had entered,
 * and schedule a coalesced redraw of the card's count. A giveaway past its
 * end time or no longer stored has ended.
 */
export const toggleGiveawayEntry = async (
  deps: GiveawayDeps,
  guildId: string,
  messageId: string,
  userId: string,
  now: number = Date.now(),
): Promise<GiveawayEntryOutcome> => {
  const repos = deps.registry.getRepos(guildId);
  const guild = deps.client.guilds.cache.get(guildId);
  if (!repos || !guild) return 'ended';
  const found = await repos.giveaway.findByMessageId(messageId);
  if (!found.ok) throw found.error;
  if (!found.value || found.value.end_time <= now) return 'ended';

  const added = await repos.giveaway.addParticipant(messageId, userId);
  if (!added.ok) throw added.error;
  let outcome: GiveawayEntryOutcome = 'entered';
  if (!added.value) {
    const removed = await repos.giveaway.removeParticipant(messageId, userId);
    if (!removed.ok) throw removed.error;
    if (!removed.value) return 'ended';
    outcome = 'withdrawn';
  }

  deps.cardRefresher.request(giveawayCardKey(messageId), () =>
    redrawOpenCard(deps, guildId, messageId).catch((error: unknown) =>
      logError(deps.logger, guildId, error),
    ),
  );
  return outcome;
};

/** Discord returns at most 100 members per request by user ID. */
const MEMBER_BATCH_SIZE = 100;

/** Attempts to fetch a batch of uncached entrants before the draw is postponed. */
const MEMBER_FETCH_ATTEMPTS = 3;

/**
 * The entrants still in the guild, fetching members the cache lacks; `null`
 * when Discord keeps failing to answer, because drawing then would silently
 * leave out every uncached entrant.
 */
const eligibleMembers = async (
  guild: Guild,
  userIds: readonly string[],
): Promise<GuildMember[] | null> => {
  const missing = userIds.filter((id) => !guild.members.cache.has(id));
  try {
    for (let i = 0; i < missing.length; i += MEMBER_BATCH_SIZE) {
      const batch = missing.slice(i, i + MEMBER_BATCH_SIZE);
      await retryWithBackoff(() => guild.members.fetch({ user: batch }), {
        attempts: MEMBER_FETCH_ATTEMPTS,
      });
    }
  } catch {
    return null;
  }
  // Members who left the guild are not eligible.
  return userIds.flatMap((id) => guild.members.cache.get(id) ?? []);
};

/** Up to `count` distinct winners, each entrant equally likely (Fisher–Yates). */
export const drawWinners = <T>(entrants: readonly T[], count: number): T[] => {
  const pool = [...entrants];
  const picks = Math.min(count, pool.length);
  for (let i = 0; i < picks; i += 1) {
    const j = i + randomInt(pool.length - i);
    [pool[i], pool[j]] = [pool[j] as T, pool[i] as T];
  }
  return pool.slice(0, picks);
};

/** How long a draw waits after Discord could not confirm its entrants, channel or card. */
export const GIVEAWAY_DRAW_POSTPONE_MS = 5 * 60 * 1000;

/** How long after its end time a draw keeps being retried before the giveaway is dropped. */
export const GIVEAWAY_DRAW_GIVE_UP_MS = 24 * 60 * 60 * 1000;

const postponeDraw = (deps: GiveawayDeps, guildId: string, messageId: string): Date => {
  const retryAt = new Date(Date.now() + GIVEAWAY_DRAW_POSTPONE_MS);
  new JobManager(deps.jobMap, deps.logger).schedule(giveawayJobKey(messageId), retryAt, () =>
    runGiveawayDraw(deps, guildId, messageId),
  );
  return retryAt;
};

/**
 * Run a deferred draw, recording a non-success outcome on the operator
 * channel. The job callback has no user to answer, so a silent return
 * would make a missing channel or message indistinguishable from a
 * completed draw. A deleted channel or card drops the record; a draw
 * Discord failed to serve is retried until {@link GIVEAWAY_DRAW_GIVE_UP_MS}
 * after its end time, then dropped too, so lost access cannot retry forever.
 */
export const runGiveawayDraw = async (
  deps: GiveawayDeps,
  guildId: string,
  messageId: string,
): Promise<void> => {
  const outcome = await scheduleGiveaway(deps, guildId, messageId);
  if (outcome.status === 'completed') return;
  if (
    (outcome.status === 'entrants_unavailable' || outcome.status === 'discord_unavailable') &&
    Date.now() - outcome.endTime >= GIVEAWAY_DRAW_GIVE_UP_MS
  ) {
    const removed = await deps.registry.getRepos(guildId)?.giveaway.deleteByMessageId(messageId);
    if (removed !== undefined && !removed.ok) throw removed.error;
    logError(
      deps.logger,
      guildId,
      outcome.status === 'discord_unavailable' ? outcome.error : null,
      {
        component: 'giveaway',
        message: 'giveaway dropped: its draw kept failing for a day after the end time',
        fields: { messageId, outcome: outcome.status },
      },
    );
    return;
  }
  if (outcome.status === 'entrants_unavailable') {
    const retryAt = postponeDraw(deps, guildId, messageId);
    deps.logger.warn(
      { guildId, messageId, retryAt: retryAt.toISOString() },
      'giveaway draw postponed: entrants could not be fetched',
    );
    return;
  }
  if (outcome.status === 'discord_unavailable') {
    const retryAt = postponeDraw(deps, guildId, messageId);
    deps.logger.warn(
      {
        component: 'giveaway',
        err: outcome.error,
        guildId,
        messageId,
        outcome: outcome.status,
        retryAt: retryAt.toISOString(),
      },
      'giveaway draw postponed: Discord could not be reached',
    );
    return;
  }
  if (outcome.status === 'message_not_found' || outcome.status === 'channel_not_found') {
    // The announcement or its channel is gone, so the draw can never be announced.
    const removed = await deps.registry.getRepos(guildId)?.giveaway.deleteByMessageId(messageId);
    if (removed !== undefined && !removed.ok) throw removed.error;
  }
  deps.logger.warn(
    { guildId, messageId, outcome: outcome.status },
    'giveaway draw did not complete',
  );
};

const REBOOT_MAX_ATTEMPTS = 3;
const rebootRetry = <T>(op: () => Promise<T>): Promise<T> =>
  retryWithBackoff(op, { attempts: REBOOT_MAX_ATTEMPTS });

export const rebootGiveawayJobs = async (
  deps: GiveawayDeps,
  recoveredGuildId?: string,
): Promise<void> => {
  const jobManager = new JobManager(deps.jobMap, deps.logger);
  const guildIds =
    recoveredGuildId === undefined ? deps.registry.listGuildIds() : [recoveredGuildId];
  await Promise.all(
    guildIds.map((guildId) =>
      withGuildContext(deps.translator, guildId, async () => {
        try {
          const repos = deps.registry.getRepos(guildId);
          if (!repos) return;
          // listAll returns Result<T, DatabaseError>. Throw the `err`
          // inside the retried op so `rebootRetry`'s backoff treats a
          // transient DB failure as retryable.
          const giveaways = await rebootRetry(async () => {
            const result = await repos.giveaway.listAll();
            if (!result.ok) throw result.error;
            return result.value;
          });
          for (const g of giveaways) {
            try {
              const end_time = new Date(g.end_time);
              if (end_time > new Date()) {
                jobManager.schedule(giveawayJobKey(g.message_id), end_time, async () => {
                  if (await findGiveaway(deps, guildId, g.message_id)) {
                    await runGiveawayDraw(deps, guildId, g.message_id);
                  }
                });
              } else {
                // Ended while the bot was down: draw now rather than drop it.
                await runGiveawayDraw(deps, guildId, g.message_id);
              }
            } catch (rowErr) {
              logError(deps.logger, guildId, rowErr);
            }
          }
        } catch (err) {
          logError(deps.logger, guildId, err);
          const debugCh = deps.registry.getChannel(guildId, 'debug');
          if (debugCh?.isSendable()) {
            await debugCh
              .send(
                opsRecoveryFailedMessage(
                  bindTranslator(deps.translator),
                  'giveaway',
                  REBOOT_MAX_ATTEMPTS,
                ),
              )
              .catch((sendErr) => logError(deps.logger, guildId, sendErr));
          }
        }
      }),
    ),
  );
};
