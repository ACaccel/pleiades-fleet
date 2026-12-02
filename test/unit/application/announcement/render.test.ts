import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  MessageFlags,
  TextDisplayBuilder,
} from 'discord.js';
import { describe, expect, it } from 'vitest';
import {
  announcementMentions,
  buildAnnouncementMessage,
  componentCountOf,
  fitsMessageLimits,
  MESSAGE_TEXT_LIMIT,
  normalizeTitle,
  textLengthOf,
  type AnnouncementView,
} from '../../../../src/application/announcement/render';
import { EMBED_COLORS } from '../../../../src/infra/discord/presentation-colors';
import {
  ANNOUNCEMENT_BODY_MAX,
  ANNOUNCEMENT_TITLE_MAX,
} from '../../../../src/persistence/schemas/announcement.schema';

const t = (key: string, params?: Record<string, string | number>): string =>
  params ? `${key} ${JSON.stringify(params)}` : key;

const view = (overrides: Partial<AnnouncementView> = {}): AnnouncementView => ({
  title: 'Maintenance',
  body: 'Tonight at **20:00**',
  roleId: '300000000000000001',
  accent: 'warning',
  showAuthor: true,
  authorId: '200000000000000001',
  imageUrl: 'attachment://announcement.png',
  ...overrides,
});

describe('buildAnnouncementMessage', () => {
  it('renders a mention above an accented container with heading, image and footer', () => {
    const message = buildAnnouncementMessage(view(), t);
    expect(message.flags).toBe(MessageFlags.IsComponentsV2);
    const [mention, card] = message.components.map((component) => component.toJSON());
    expect(mention).toEqual({ type: 10, content: '<@&300000000000000001>' });
    expect(card).toMatchObject({
      type: 17,
      accent_color: EMBED_COLORS.warning,
      components: [
        { type: 10, content: '## Maintenance\nTonight at **20:00**' },
        { type: 12, items: [{ media: { url: 'attachment://announcement.png' } }] },
        {
          type: 10,
          content: expect.stringMatching(/^-# replies:announce\.footer .*<@200000000000000001>/),
        },
      ],
    });
  });

  it('pings exactly the chosen role and nobody else', () => {
    expect(buildAnnouncementMessage(view(), t).allowedMentions).toEqual({
      parse: [],
      roles: ['300000000000000001'],
    });
    expect(announcementMentions(null)).toEqual({ parse: [] });
  });

  it('omits the mention, heading, image and footer when not chosen', () => {
    const message = buildAnnouncementMessage(
      view({ roleId: null, title: '   ', imageUrl: null, showAuthor: false }),
      t,
    );
    expect(message.components).toHaveLength(1);
    expect(message.components[0]?.toJSON()).toMatchObject({
      components: [{ type: 10, content: 'Tonight at **20:00**' }],
    });
    expect(message.allowedMentions).toEqual({ parse: [] });
  });

  it('keeps a title on one line', () => {
    expect(normalizeTitle(' Line one\nline two ')).toBe('Line one line two');
    expect(normalizeTitle(null)).toBeNull();
  });

  it('fits the 4000-character limit at the maximum title and body', () => {
    const message = buildAnnouncementMessage(
      view({ title: 't'.repeat(ANNOUNCEMENT_TITLE_MAX), body: 'b'.repeat(ANNOUNCEMENT_BODY_MAX) }),
      t,
    );
    expect(textLengthOf(message.components)).toBeLessThan(MESSAGE_TEXT_LIMIT - 500);
    expect(fitsMessageLimits(message.components)).toBe(true);
  });

  it('counts nested components and text toward the Discord limits', () => {
    const card = new ContainerBuilder().addActionRowComponents(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId('a').setLabel('a').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId('b').setLabel('b').setStyle(ButtonStyle.Primary),
      ),
    );
    expect(componentCountOf([card])).toBe(4);
    const long = new ContainerBuilder().addTextDisplayComponents(
      new TextDisplayBuilder().setContent('x'.repeat(2500)),
      new TextDisplayBuilder().setContent('y'.repeat(2500)),
    );
    expect(textLengthOf([long])).toBe(5000);
    expect(fitsMessageLimits([long])).toBe(false);
  });
});
