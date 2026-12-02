/**
 * The avatar reply shared by the user menu and the message menu, so both
 * show the same card for the same person: one Components V2 container with
 * the avatar in a gallery (the server avatar beside the global one when the
 * member has both) and link buttons that open each image at full size.
 */
import type {
  MessageContextMenuCommandInteraction,
  User,
  UserContextMenuCommandInteraction,
} from 'discord.js';
import {
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  MediaGalleryBuilder,
  MessageFlags,
  TextDisplayBuilder,
  escapeMarkdown,
  type InteractionEditReplyOptions,
} from 'discord.js';
import type { BaseBot } from '@bot';

import { EMBED_COLORS } from '../../../infra/discord/presentation-colors';
import { replyForError } from '../../../infra/discord/reply-for-error';

/** Discord's largest avatar size; animated avatars keep their GIF format. */
const AVATAR_SIZE = 4096;

type T = (key: string, params?: Record<string, string>) => string;

interface AvatarCard {
  readonly name: string;
  readonly globalUrl: string;
  /** Set only when the member has a server profile avatar. */
  readonly serverUrl?: string;
}

/** `t` resolves keys under `replies:menu_get_avatar`. Exported for tests. */
export const avatarReply = (
  card: AvatarCard,
  t: T,
): InteractionEditReplyOptions & { flags: MessageFlags.IsComponentsV2 } => {
  // A server profile avatar comes first, as Discord shows it in that server.
  const images = [
    ...(card.serverUrl === undefined
      ? []
      : [{ url: card.serverUrl, label: t('server_avatar'), open: t('open_server') }]),
    { url: card.globalUrl, label: t('global_avatar'), open: t('open_global') },
  ];
  const container = new ContainerBuilder()
    .setAccentColor(EMBED_COLORS.info)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`### ${t('title', { user: escapeMarkdown(card.name) })}`),
    )
    .addMediaGalleryComponents(
      new MediaGalleryBuilder().addItems(
        images.map((image) => (item) => item.setURL(image.url).setDescription(image.label)),
      ),
    )
    .addActionRowComponents((row) =>
      row.addComponents(
        images.map((image) =>
          new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(image.open).setURL(image.url),
        ),
      ),
    );
  return {
    components: [container],
    flags: MessageFlags.IsComponentsV2,
    allowedMentions: { parse: [] },
  };
};

export const replyWithAvatar = async (
  interaction: UserContextMenuCommandInteraction | MessageContextMenuCommandInteraction,
  bot: BaseBot,
  user: User,
): Promise<void> => {
  await interaction.deferReply();
  const t: T = (key, params) => bot.translator?.t(`replies:menu_get_avatar.${key}`, params) ?? '';
  // Once the V2 reply has been tried, an error must not edit `content` into it.
  let replied = false;
  try {
    const member = (await interaction.guild?.members.fetch(user.id).catch(() => null)) ?? undefined;
    const globalUrl = user.displayAvatarURL({ size: AVATAR_SIZE });
    const serverUrl = member?.avatar ? member.displayAvatarURL({ size: AVATAR_SIZE }) : undefined;
    replied = true;
    await interaction.editReply(
      avatarReply(
        {
          name: member?.displayName ?? user.displayName,
          globalUrl,
          ...(serverUrl === undefined ? {} : { serverUrl }),
        },
        t,
      ),
    );
  } catch (error) {
    await replyForError(
      interaction,
      bot,
      error,
      'replies:menu_get_avatar.failed',
      interaction.guildId,
      { privateAfterPublicReply: replied },
    );
  }
};
