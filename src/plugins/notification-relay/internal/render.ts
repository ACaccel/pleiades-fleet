/** Renders a relayed notification as one Components V2 container. */
import { ContainerBuilder } from 'discord.js';

import type { Translator } from '../../../core/i18n';
import { EMBED_COLORS } from '../../../infra/discord/presentation-colors';
import { divider, textBlock, V2_MAX_TEXT_LENGTH } from '../../../infra/discord/v2';
import type { Notification, NotificationTone, StageState } from './request';

/** An update this much older than its delivery is marked as delivered late. */
export const DELAYED_DELIVERY_THRESHOLD_MS = 2 * 60_000;

const STAGE_MARKS: Readonly<Record<StageState, string>> = {
  pending: '○',
  running: '●',
  done: '✓',
  failed: '✗',
  skipped: '–',
};

const TONE_COLORS: Readonly<Record<NotificationTone, number>> = {
  neutral: EMBED_COLORS.neutral,
  info: EMBED_COLORS.info,
  success: EMBED_COLORS.success,
  warning: EMBED_COLORS.warning,
  danger: EMBED_COLORS.error,
};

/** A label or a source sits on one line. */
const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();

const truncate = (text: string, limit: number): string =>
  text.length <= limit ? text : `${text.slice(0, Math.max(0, limit - 1))}…`;

/** Discord renders this markup in each viewer's own time zone. */
const discordTime = (at: Date): string => `<t:${Math.floor(at.getTime() / 1000)}:f>`;

/**
 * The heading links the title when the caller gave a URL. A heading cannot
 * span lines, so line breaks in the title become spaces.
 */
const heading = (notification: Notification): string => {
  const title = oneLine(notification.title);
  return `### ${notification.url === undefined ? title : `[${title}](${notification.url})`}`;
};

/**
 * One container: the title, the description and the stage lines, then the
 * caller's fields and the late-delivery line, and as subtext the source and
 * the time the caller produced the update (falling back to the delivery
 * time). The tone sets the accent.
 *
 * The request schema bounds every part, but together they can exceed the
 * 4000-character text limit of a V2 message, so the description, the only
 * long free text, takes what the other parts leave.
 */
export const renderNotification = (
  notification: Notification,
  translator: Pick<Translator, 't'>,
  deliveredAt: Date,
): ContainerBuilder => {
  const occurredAt =
    notification.occurredAt === undefined ? deliveredAt : new Date(notification.occurredAt);
  const stageLines = (notification.stages ?? []).map(
    (stage) => `${STAGE_MARKS[stage.state]} ${stage.label}`,
  );
  const details = (notification.fields ?? []).map(
    (field) => `**${oneLine(field.label)}** ${field.value}`,
  );
  if (deliveredAt.getTime() - occurredAt.getTime() > DELAYED_DELIVERY_THRESHOLD_MS) {
    details.push(
      `**${translator.t('replies:notification_relay.delayed_field')}** ${discordTime(deliveredAt)}`,
    );
  }
  const source = notification.source === undefined ? '' : oneLine(notification.source);
  const footer = `-# ${source.length > 0 ? `${source} · ` : ''}${discordTime(occurredAt)}`;
  const detailText = details.join('\n');

  const head = heading(notification);
  const stageText = stageLines.join('\n');
  // Every other part, plus the two blank lines around the description.
  const reserved = head.length + stageText.length + detailText.length + footer.length + 4;
  const description = truncate(notification.description ?? '', V2_MAX_TEXT_LENGTH - reserved);
  const body = [head, description, stageText].filter((part) => part.length > 0);

  const card = new ContainerBuilder()
    .setAccentColor(TONE_COLORS[notification.tone ?? 'neutral'])
    .addTextDisplayComponents(textBlock(body.join('\n\n')))
    .addSeparatorComponents(divider());
  if (detailText.length > 0) card.addTextDisplayComponents(textBlock(detailText));
  return card.addTextDisplayComponents(textBlock(footer));
};
