/**
 * The `/traffic` reply: one Components V2 container with the report title,
 * the dashboard image and, for activity dashboards, the details image, each in
 * its own gallery so both show at full container width. Overview and channel
 * reports add the top messages below the images, each a section whose link
 * button jumps to the message and whose text stays selectable.
 *
 * Nothing in it pings. The container stays inside Discord's limits of 40 components and 4000
 * characters: top messages that would not fit become one "N more" line.
 */
import {
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  MediaGalleryBuilder,
  MessageFlags,
  SectionBuilder,
  SeparatorBuilder,
  TextDisplayBuilder,
} from 'discord.js';

import { EMBED_COLORS } from '../../../../infra/discord/presentation-colors';
import { V2_MAX_COMPONENTS, V2_MAX_TEXT_LENGTH } from '../../../../infra/discord/v2';

import type { HotMessages } from './hot-messages';
import type { TrafficOutcome } from './run';
import type { TFn } from './types';

const DASHBOARD_FILE = 'traffic-dashboard.png';
const DETAILS_FILE = 'traffic-details.png';
const TITLE_LIMIT = 256;
/** Components a top-message section adds: the section, its text and its button. */
const SECTION_COMPONENTS = 3;
/** Kept free for the "N more" line. */
const MORE_RESERVE = { components: 1, text: 100 } as const;

const clip = (text: string, limit: number): string =>
  text.length <= limit ? text : `${text.slice(0, limit - 1)}…`;

export interface DashboardReply {
  readonly title: string;
  readonly image: Buffer;
  /** A second image, shown under the first. */
  readonly details?: Buffer;
  /** The top messages, listed under the images. */
  readonly hot?: HotMessages;
}

const gallery = (file: string): MediaGalleryBuilder =>
  new MediaGalleryBuilder().addItems((item) => item.setURL(`attachment://${file}`));

const text = (content: string): TextDisplayBuilder => new TextDisplayBuilder().setContent(content);

/**
 * Add the top messages while they fit in what the container has left; `used`
 * is what the container already holds.
 */
const addHotMessages = (
  container: ContainerBuilder,
  hot: HotMessages,
  used: { readonly components: number; readonly text: number },
  t: TFn,
): void => {
  container
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(text(hot.heading));
  let components = used.components + 2;
  let length = used.text + hot.heading.length;
  const jump = t('replies:traffic.hot.jump');
  for (const [index, entry] of hot.entries.entries()) {
    const fits =
      components + SECTION_COMPONENTS <= V2_MAX_COMPONENTS - MORE_RESERVE.components &&
      length + entry.text.length <= V2_MAX_TEXT_LENGTH - MORE_RESERVE.text;
    if (!fits) {
      container.addTextDisplayComponents(
        text(`-# ${t('replies:traffic.hot.more', { count: hot.entries.length - index })}`),
      );
      return;
    }
    container.addSectionComponents(
      new SectionBuilder()
        .addTextDisplayComponents(text(entry.text))
        .setButtonAccessory(
          new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(jump).setURL(entry.url),
        ),
    );
    components += SECTION_COMPONENTS;
    length += entry.text.length;
  }
};

export const dashboardReply = (reply: DashboardReply, t: TFn): TrafficOutcome => {
  const title = `### ${clip(reply.title, TITLE_LIMIT)}`;
  const container = new ContainerBuilder()
    .setAccentColor(EMBED_COLORS.info)
    .addTextDisplayComponents(text(title))
    .addMediaGalleryComponents(gallery(DASHBOARD_FILE));
  const files = [new AttachmentBuilder(reply.image, { name: DASHBOARD_FILE })];
  if (reply.details !== undefined) {
    container.addMediaGalleryComponents(gallery(DETAILS_FILE));
    files.push(new AttachmentBuilder(reply.details, { name: DETAILS_FILE }));
  }
  if (reply.hot !== undefined) {
    // The container, the title and one component per gallery.
    const components = 2 + files.length;
    addHotMessages(container, reply.hot, { components, text: title.length }, t);
  }
  return {
    kind: 'reply',
    payload: {
      components: [container],
      files,
      flags: MessageFlags.IsComponentsV2,
      allowedMentions: { parse: [] },
    },
  };
};
