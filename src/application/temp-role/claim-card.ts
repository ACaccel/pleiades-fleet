/**
 * The temporary-role claim card: a Components V2 message naming the role,
 * its creator, its expiry and how many members hold it, with the
 * `toggle_role` button that `/role panel` also uses. It is a live card
 * (see `src/infra/discord/AGENTS.md#live-cards`): a toggle asks for a
 * coalesced redraw, and expiry or cancellation settles it into its closed
 * state without buttons. Claim messages posted as plain text with a
 * legacy button row keep routing through the same button and convert on
 * their next redraw.
 */
import {
  ButtonStyle,
  ContainerBuilder,
  time,
  TimestampStyles,
  type Guild,
  type Role,
} from 'discord.js';

import type { BoundTranslate } from '../../core/i18n';
import { bindTranslator } from '../../core/i18n';
import { logError } from '../../core/logger';
import { encodeId } from '../../infra/discord/custom-id';
import { EMBED_COLORS } from '../../infra/discord/presentation-colors';
import {
  actionButton,
  sectionWithButton,
  textBlock,
  type V2TopLevelComponent,
  v2Edit,
} from '../../infra/discord/v2';
import type { TempRoleDoc } from '../../persistence/schemas/temp-role.schema';
import type { ScheduledCardDeps } from '../scheduled-card-deps';

/** Card-refresher keys of claim cards; the plugin drops them by this prefix on shutdown. */
export const TEMP_ROLE_CARD_PREFIX = 'temp-role-card:';
const cardKey = (roleId: string): string => `${TEMP_ROLE_CARD_PREFIX}${roleId}`;

type CardDeps = Pick<
  ScheduledCardDeps<'tempRole'>,
  'client' | 'registry' | 'logger' | 'translator' | 'cardRefresher'
>;

interface OpenCard {
  readonly roleId: string;
  readonly creatorId: string;
  readonly expiresAt: number;
  readonly holders: number;
}

/** The open card: who made the role, when it ends and how many hold it. */
export const renderClaimCard = (t: BoundTranslate, card: OpenCard): V2TopLevelComponent[] => {
  const expiry = Math.floor(card.expiresAt / 1000);
  return [
    new ContainerBuilder().setAccentColor(EMBED_COLORS.info).addSectionComponents(
      sectionWithButton(
        [
          t('replies:temp_role.card_title', { role: `<@&${card.roleId}>` }),
          [
            t('replies:temp_role.card_creator', { creator: `<@${card.creatorId}>` }),
            t('replies:temp_role.card_expiry', {
              relative: time(expiry, TimestampStyles.RelativeTime),
              at: time(expiry, TimestampStyles.ShortDateTime),
            }),
            t('replies:temp_role.card_holders', { count: card.holders }),
          ].join('\n'),
          `-# ${t('replies:temp_role.card_hint')}`,
        ],
        actionButton(
          encodeId('toggle_role', card.roleId),
          t('replies:temp_role.button_label'),
          ButtonStyle.Primary,
        ),
      ),
    ),
  ];
};

/** The closed card, without buttons. Names the role in text: the role itself is gone. */
export const renderClosedClaimCard = (
  t: BoundTranslate,
  roleName: string,
  reason: 'expired' | 'cancelled',
): V2TopLevelComponent[] => [
  new ContainerBuilder()
    .setAccentColor(EMBED_COLORS.neutral)
    .addTextDisplayComponents(textBlock(t(`replies:temp_role.${reason}`, { role: roleName }))),
];

/**
 * Members holding `role`. Holders count only once every member is cached,
 * so an incomplete cache (after a restart) is filled first; with the
 * members intent, later joins and role changes keep it current.
 */
const countHolders = async (deps: CardDeps, guild: Guild, role: Role): Promise<number> => {
  if (guild.members.cache.size < guild.memberCount) {
    await guild.members.fetch().catch((error: unknown) => logError(deps.logger, guild.id, error));
  }
  return role.members.size;
};

const fetchClaimMessage = async (deps: CardDeps, guild: Guild, doc: TempRoleDoc) => {
  const channel =
    guild.channels.cache.get(doc.channel_id) ??
    (await deps.client.channels.fetch(doc.channel_id).catch(() => null));
  if (!channel?.isTextBased()) return null;
  return channel.messages.fetch(doc.message_id).catch(() => null);
};

/** Redraw the open card from the stored row and the role's current holders. */
const redraw = async (deps: CardDeps, guildId: string, roleId: string): Promise<void> => {
  const found = await deps.registry.getRepos(guildId)?.tempRole.findByRoleId(roleId);
  if (found === undefined) return;
  if (!found.ok) throw found.error;
  const doc = found.value;
  const guild = deps.client.guilds.cache.get(guildId);
  const role = guild?.roles.cache.get(roleId);
  if (doc === undefined || guild === undefined || role === undefined) return;
  const message = await fetchClaimMessage(deps, guild, doc);
  if (message === null) return;
  const holders = await countHolders(deps, guild, role);
  await message.edit(
    v2Edit(
      renderClaimCard(bindTranslator(deps.translator), {
        roleId,
        creatorId: doc.creator_id,
        expiresAt: doc.expires_at,
        holders,
      }),
    ),
  );
};

/** Ask for a coalesced redraw after a member claimed or dropped the role. */
export const requestClaimCardRefresh = (deps: CardDeps, guildId: string, roleId: string): void => {
  deps.cardRefresher.request(cardKey(roleId), async () => {
    await redraw(deps, guildId, roleId).catch((error: unknown) =>
      logError(deps.logger, guildId, error),
    );
  });
};

/**
 * Settle the card into its closed state, after any redraw in flight and
 * instead of any pending one. Failures are logged: the role is already gone.
 */
export const closeClaimCard = (
  deps: CardDeps,
  guild: Guild,
  doc: TempRoleDoc,
  reason: 'expired' | 'cancelled',
): Promise<void> =>
  deps.cardRefresher.settle(cardKey(doc.role_id), async () => {
    try {
      const message = await fetchClaimMessage(deps, guild, doc);
      await message?.edit(
        v2Edit(renderClosedClaimCard(bindTranslator(deps.translator), doc.role_name, reason)),
      );
    } catch (error) {
      logError(deps.logger, guild.id, error);
    }
  });
