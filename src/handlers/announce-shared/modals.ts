import {
  ChannelSelectMenuBuilder,
  LabelBuilder,
  ModalBuilder,
  RoleSelectMenuBuilder,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
} from 'discord.js';
import { ANNOUNCEMENT_CHANNEL_TYPES } from '../../application/announcement/access';
import type { BoundTranslate } from '../../core/i18n';
import {
  ANNOUNCEMENT_ACCENTS,
  ANNOUNCEMENT_BODY_MAX,
  ANNOUNCEMENT_TITLE_MAX,
} from '../../persistence/schemas/announcement.schema';
import { announceId } from './custom-id';
import type { AnnounceDraft, AnnounceSession } from './session';

interface ContentValues {
  readonly channelId: string | null;
  readonly title: string | null;
  readonly body: string;
  readonly roleId: string | null;
}

const label = (t: BoundTranslate, key: string): LabelBuilder =>
  new LabelBuilder().setLabel(t(`replies:announce.modal.${key}`));

const text = (
  id: string,
  style: TextInputStyle,
  maximum: number,
  required: boolean,
  value: string | null,
): TextInputBuilder => {
  const input = new TextInputBuilder()
    .setCustomId(id)
    .setStyle(style)
    .setMaxLength(maximum)
    .setRequired(required);
  return value ? input.setValue(value) : input;
};

export const contentLabels = (
  values: ContentValues,
  t: BoundTranslate,
  options: { readonly targets: boolean },
): LabelBuilder[] => {
  const channel = new ChannelSelectMenuBuilder()
    .setCustomId('channel')
    .setChannelTypes(...ANNOUNCEMENT_CHANNEL_TYPES)
    .setMinValues(1)
    .setMaxValues(1)
    .setRequired(true);
  if (values.channelId) channel.setDefaultChannels(values.channelId);
  const role = new RoleSelectMenuBuilder()
    .setCustomId('role')
    .setMinValues(0)
    .setMaxValues(1)
    .setRequired(false);
  if (values.roleId) role.setDefaultRoles(values.roleId);
  return [
    ...(options.targets ? [label(t, 'channel').setChannelSelectMenuComponent(channel)] : []),
    label(t, 'title').setTextInputComponent(
      text('title', TextInputStyle.Short, ANNOUNCEMENT_TITLE_MAX, false, values.title),
    ),
    label(t, 'body').setTextInputComponent(
      text('body', TextInputStyle.Paragraph, ANNOUNCEMENT_BODY_MAX, true, values.body),
    ),
    ...(options.targets
      ? [
          label(t, 'role')
            .setDescription(t('replies:announce.modal.role_hint'))
            .setRoleSelectMenuComponent(role),
        ]
      : []),
  ];
};

export const timeLabel = (
  t: BoundTranslate,
  timeZone: string,
  value: string,
  required: boolean,
): LabelBuilder =>
  label(t, 'time')
    .setDescription(
      t(
        required ? 'replies:announce.modal.time_required_hint' : 'replies:announce.modal.time_hint',
        {
          zone: timeZone,
        },
      ),
    )
    .setTextInputComponent(
      text('time', TextInputStyle.Short, 16, required, value).setPlaceholder('YYYY-MM-DD HH:mm'),
    );

/** The draft form: channel, title, body, role and publish time. */
export const buildDraftModal = (
  session: AnnounceSession,
  nonce: string,
  t: BoundTranslate,
  timeZone: string,
  editing: boolean,
): ModalBuilder =>
  new ModalBuilder()
    .setCustomId(announceId('d_submit', session.id, { kind: 'card' }, nonce))
    .setTitle(
      t(editing ? 'replies:announce.modal.edit_title' : 'replies:announce.modal.create_title'),
    )
    .setLabelComponents(
      ...contentLabels(session.draft, t, { targets: true }),
      timeLabel(t, timeZone, session.draft.publishTime, false),
    );

/** Accent colour and author footer. */
export const buildMoreOptionsModal = (
  session: AnnounceSession,
  nonce: string,
  t: BoundTranslate,
  draft: AnnounceDraft = session.draft,
): ModalBuilder =>
  new ModalBuilder()
    .setCustomId(announceId('d_more_submit', session.id, { kind: 'card' }, nonce))
    .setTitle(t('replies:announce.modal.more_title'))
    .setLabelComponents(
      label(t, 'accent').setStringSelectMenuComponent(
        new StringSelectMenuBuilder().setCustomId('accent').addOptions(
          ANNOUNCEMENT_ACCENTS.map((accent) => ({
            label: t(`replies:announce.accent.${accent}`),
            value: accent,
            default: accent === draft.accent,
          })),
        ),
      ),
      label(t, 'show_author').setStringSelectMenuComponent(
        new StringSelectMenuBuilder().setCustomId('show_author').addOptions(
          (['on', 'off'] as const).map((value) => ({
            label: t(`replies:announce.modal.show_author_${value}`),
            value,
            default: (value === 'on') === draft.showAuthor,
          })),
        ),
      ),
    );
