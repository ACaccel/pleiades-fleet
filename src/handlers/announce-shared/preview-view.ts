import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  MessageFlags,
  SeparatorBuilder,
  SeparatorSpacingSize,
  TextDisplayBuilder,
} from 'discord.js';
import { formatPublishTime } from '../../application/announcement/publish-time';
import {
  buildAnnouncementContainer,
  buildAnnouncementLine,
  type TopLevelComponent,
} from '../../application/announcement/render';
import type { BoundTranslate } from '../../core/i18n';
import { announceId } from './custom-id';
import type { DraftCheck } from './draft-check';
import type { AnnounceSession } from './session';

export interface PanelPayload {
  readonly flags: MessageFlags.IsComponentsV2;
  readonly components: TopLevelComponent[];
  readonly allowedMentions: { readonly parse: [] };
}

export const panelPayload = (components: TopLevelComponent[]): PanelPayload => ({
  flags: MessageFlags.IsComponentsV2,
  components,
  allowedMentions: { parse: [] },
});

export const textBlock = (content: string): TextDisplayBuilder =>
  new TextDisplayBuilder().setContent(content);

export const divider = (): SeparatorBuilder =>
  new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small);

const summaryLine = (
  session: AnnounceSession,
  check: DraftCheck,
  t: BoundTranslate,
  timeZone: string,
  now: number,
): string => {
  const { draft } = session;
  const parts = [
    draft.channelId === null
      ? t('replies:announce.preview.no_channel')
      : t('replies:announce.preview.channel', { channel: `<#${draft.channelId}>` }),
    draft.roleId === null
      ? t('replies:announce.preview.no_role')
      : t('replies:announce.preview.role', { role: `<@&${draft.roleId}>` }),
    typeof check.publishAt === 'number'
      ? t('replies:announce.preview.at', {
          time: formatPublishTime(check.publishAt, timeZone, t, now),
        })
      : t('replies:announce.preview.now'),
  ];
  return `-# ${parts.join(t('replies:announce.summary_separator'))}`;
};

/**
 * The announcement exactly as members will see it, then the publish
 * summary, any problems and the draft controls inside the same card.
 */
export const renderPreview = (
  session: AnnounceSession,
  check: DraftCheck,
  t: BoundTranslate,
  timeZone: string,
  now: number,
): PanelPayload => {
  const { draft } = session;
  const card = buildAnnouncementContainer(
    { ...draft, authorId: session.actor.userId, imageUrl: draft.image?.url ?? null },
    t,
  );
  card
    .addSeparatorComponents(divider())
    .addTextDisplayComponents(textBlock(summaryLine(session, check, t, timeZone, now)));
  if (check.problems.length > 0)
    card.addTextDisplayComponents(
      textBlock(
        [t('replies:announce.preview.problems'), ...check.problems.map((line) => `- ${line}`)].join(
          '\n',
        ),
      ),
    );
  const scheduled = typeof check.publishAt === 'number';
  card.addActionRowComponents(
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(announceId('d_go', session.id))
        .setLabel(t(`replies:announce.button.${scheduled ? 'schedule' : 'publish_now'}`))
        .setStyle(scheduled ? ButtonStyle.Primary : ButtonStyle.Success)
        .setDisabled(check.problems.length > 0),
      new ButtonBuilder()
        .setCustomId(announceId('d_edit', session.id))
        .setLabel(t('replies:announce.button.edit'))
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId(announceId('d_more', session.id))
        .setLabel(t('replies:announce.button.more'))
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId(announceId('d_cancel', session.id))
        .setLabel(t('replies:announce.button.cancel'))
        .setStyle(ButtonStyle.Danger),
    ),
  );
  // The ping line goes out as its own message before the card; showing it here
  // lets staff see exactly what members get. This ephemeral preview pings nobody.
  const line = buildAnnouncementLine(draft, t);
  return panelPayload([...(line ? [textBlock(line.content)] : []), card]);
};

/** The preview after the author discards the draft. */
export const renderDiscarded = (t: BoundTranslate): PanelPayload =>
  panelPayload([
    new ContainerBuilder().addTextDisplayComponents(
      textBlock(t('replies:announce.notice.discarded')),
    ),
  ]);
