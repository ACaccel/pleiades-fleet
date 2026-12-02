import { ChannelType, MessageFlags, type ChatInputCommandInteraction } from 'discord.js';
import type { BaseBot } from '@bot';
import {
  announceContext,
  type AnnounceComponentInteraction,
  type AnnounceContext,
} from './context';
import type { AnnounceId } from './custom-id';
import { checkDraft } from './draft-check';
import { commitDraft } from './draft-commit';
import { validateUpload } from './image-option';
import { buildDraftModal, buildMoreOptionsModal } from './modals';
import { renderDiscarded, renderPreview } from './preview-view';
import { readContent, readMoreOptions } from './read-modal';
import { announceSessions, AnnounceNotice, type AnnounceSession } from './session';

/** `/announce create`: open a draft and its form; nothing is stored before publishing. */
export const openAnnouncementDraft = async (
  interaction: ChatInputCommandInteraction,
  bot: BaseBot,
): Promise<void> => {
  const context = await announceContext(interaction, bot, { fresh: false });
  const image = validateUpload(interaction.options.getAttachment('image'));
  const channel = interaction.channel;
  const session = announceSessions(bot).open(context.actor, {
    channelId:
      channel?.type === ChannelType.GuildText || channel?.type === ChannelType.GuildAnnouncement
        ? channel.id
        : null,
    title: null,
    body: '',
    roleId: null,
    publishTime: '',
    accent: 'info',
    showAuthor: true,
    image,
  });
  const nonce = announceSessions(bot).issueDraftNonce(session);
  await interaction.showModal(buildDraftModal(session, nonce, context.t, context.timeZone, false));
};

const showPreview = async (
  interaction: AnnounceComponentInteraction,
  context: AnnounceContext,
  session: AnnounceSession,
): Promise<void> => {
  const now = Date.now();
  const check = await checkDraft(context, session.draft, now);
  await interaction.editReply(renderPreview(session, check, context.t, context.timeZone, now));
};

/** Buttons and forms on a draft's private preview. */
export const handleDraftInteraction = async (
  interaction: AnnounceComponentInteraction,
  bot: BaseBot,
  id: AnnounceId,
): Promise<void> => {
  const opensModal = interaction.isButton() && (id.action === 'd_edit' || id.action === 'd_more');
  const context = await announceContext(interaction, bot, { fresh: !opensModal });
  const sessions = announceSessions(bot);
  const session = sessions.get(id.target, context.actor, interaction.message?.id);
  if (interaction.isButton() && id.action === 'd_edit') {
    const nonce = sessions.issueDraftNonce(session);
    await interaction.showModal(buildDraftModal(session, nonce, context.t, context.timeZone, true));
  } else if (interaction.isButton() && id.action === 'd_more') {
    const nonce = sessions.issueDraftNonce(session);
    await interaction.showModal(buildMoreOptionsModal(session, nonce, context.t));
  } else if (interaction.isButton() && id.action === 'd_cancel') {
    sessions.close(session.id);
    await interaction.update(renderDiscarded(context.t));
  } else if (interaction.isButton() && id.action === 'd_go') {
    await interaction.deferUpdate();
    session.busy = true;
    try {
      await commitDraft(interaction, context, session, bot);
    } finally {
      session.busy = false;
    }
  } else if (
    interaction.isModalSubmit() &&
    (id.action === 'd_submit' || id.action === 'd_more_submit')
  ) {
    sessions.consumeDraftNonce(session, id.nonce);
    if (id.action === 'd_more_submit')
      Object.assign(session.draft, readMoreOptions(interaction.fields));
    else
      Object.assign(session.draft, readContent(interaction.fields, true), {
        publishTime: interaction.fields.getTextInputValue('time').trim(),
      });
    if (session.messageId === undefined) {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      await showPreview(interaction, context, session);
      session.messageId = (await interaction.fetchReply()).id;
    } else {
      await interaction.deferUpdate();
      await showPreview(interaction, context, session);
    }
  } else throw new AnnounceNotice('replies:announce.invalid');
};
