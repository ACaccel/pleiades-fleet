/**
 * The hybrid `/ban_user` punishment: a Discord timeout when the bot can
 * apply one, otherwise a guild-wide message ban the bot enforces itself
 * by deleting the target's new messages. Either way the target cannot use
 * this bot in the guild until the punishment ends.
 */
import { PermissionFlagsBits, type Guild, type GuildMember } from 'discord.js';

import { logError } from '../../core/logger';
import { nowOf, type ModerationVoteDeps } from './deps';
import type { PunishMode } from './member-punishments';

export interface AppliedPunishment {
  readonly mode: PunishMode;
  /** Epoch milliseconds the punishment ends. */
  readonly until: number;
}

type PunishDeps = Pick<
  ModerationVoteDeps,
  'botId' | 'registry' | 'punishments' | 'logger' | 'translator' | 'personaName' | 'now'
>;

/**
 * Whether the bot holds Manage Messages at guild level, which a message ban
 * needs. Channel overwrites can still deny it in individual channels.
 */
const canDeleteMessages = (guild: Pick<Guild, 'members'>): boolean =>
  guild.members.me?.permissions.has(PermissionFlagsBits.ManageMessages) === true;

/** Whether a vote could punish `member` at all: by timeout or by message ban. */
export const isPunishable = (
  member: Pick<GuildMember, 'moderatable'>,
  guild: Pick<Guild, 'members'>,
): boolean => member.moderatable || canDeleteMessages(guild);

/** Bots and this bot's configured admins can never be punished by a vote. */
export const isProtectedTarget = (
  deps: Pick<ModerationVoteDeps, 'isAdmin'>,
  member: Pick<GuildMember, 'id' | 'user'>,
): boolean => member.user.bot || deps.isAdmin(member.id);

const recordPunishment = async (
  deps: PunishDeps,
  guildId: string,
  voteId: string,
  punishment: AppliedPunishment,
): Promise<void> => {
  try {
    const repo = deps.registry.getRepos(guildId)?.moderationVote;
    if (!repo) throw new Error('Moderation vote repository unavailable');
    const recorded = await repo.recordPunishment(
      deps.botId,
      voteId,
      punishment.mode,
      punishment.until,
    );
    if (!recorded.ok) throw recorded.error;
  } catch (error: unknown) {
    // The punishment stays enforced in memory; only a restart would drop it.
    logError(deps.logger, guildId, error);
  }
};

/**
 * Punish `target` for `durationMs`: time them out when Discord allows it,
 * else ban their messages when the bot may delete them. The result enters
 * the in-memory index and, given the vote's ID, is stored on the vote so a
 * restart restores it. `undefined` when neither punishment could apply.
 */
export const punishMember = async (
  deps: PunishDeps,
  guild: Pick<Guild, 'id' | 'members'>,
  target: GuildMember,
  durationMs: number,
  voteId?: string,
): Promise<AppliedPunishment | undefined> => {
  let mode: PunishMode | undefined;
  if (target.moderatable) {
    try {
      await target.timeout(
        durationMs,
        deps.translator?.t('replies:ban_user.timeout_reason', { persona: deps.personaName() }) ??
          '',
      );
      mode = 'timeout';
    } catch (error: unknown) {
      // Usually a missing Moderate Members permission or a target above the
      // bot in the role hierarchy; the operator needs to see which.
      logError(deps.logger, guild.id, error);
    }
  }
  if (mode === undefined && canDeleteMessages(guild)) mode = 'message_ban';
  if (mode === undefined) return undefined;
  const punishment: AppliedPunishment = { mode, until: nowOf(deps) + durationMs };
  deps.punishments.add({ guildId: guild.id, userId: target.id, ...punishment });
  if (voteId !== undefined) await recordPunishment(deps, guild.id, voteId, punishment);
  return punishment;
};
