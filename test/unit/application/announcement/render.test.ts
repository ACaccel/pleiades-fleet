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
  buildAnnouncementLine,
  buildAnnouncementMessage,
  LINE_SUMMARY_MAX,
  lineSummaryOf,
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
  it('renders an accented container with heading, image and footer, and no role mention', () => {
    const message = buildAnnouncementMessage(view(), t);
    expect(message.flags).toBe(MessageFlags.IsComponentsV2);
    expect(message.components).toHaveLength(1);
    expect(message.components[0]?.toJSON()).toMatchObject({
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
    expect(JSON.stringify(message.components)).not.toContain('<@&');
  });

  it('never pings, even for a post with a role', () => {
    expect(buildAnnouncementMessage(view(), t).allowedMentions).toEqual({ parse: [] });
    expect(announcementMentions(null)).toEqual({ parse: [] });
    expect(announcementMentions('300000000000000001')).toEqual({
      parse: [],
      roles: ['300000000000000001'],
    });
  });

  it('keeps the role mention above the card for a post from before the ping line', () => {
    const message = buildAnnouncementMessage(view(), t, { legacyRoleMention: true });
    expect(message.components[0]?.toJSON()).toEqual({
      type: 10,
      content: '<@&300000000000000001>',
    });
    expect(message.allowedMentions).toEqual({ parse: [], roles: ['300000000000000001'] });
    expect(
      buildAnnouncementMessage(view({ roleId: null }), t, { legacyRoleMention: true }).components,
    ).toHaveLength(1);
  });

  it('omits the heading, image and footer when not chosen', () => {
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

describe('buildAnnouncementLine', () => {
  it('mentions exactly the role and names the title', () => {
    expect(buildAnnouncementLine(view(), t)).toEqual({
      content: `<@&300000000000000001> replies:announce.ping_line {"title":"Maintenance"}`,
      allowedMentions: { parse: [], roles: ['300000000000000001'] },
    });
  });

  it('is absent without a role', () => {
    expect(buildAnnouncementLine(view({ roleId: null }), t)).toBeNull();
  });

  it('falls back to the first non-empty body line when there is no title', () => {
    expect(lineSummaryOf({ title: null, body: '\n  \n Tonight   at **20:00**\nmore' })).toBe(
      'Tonight at **20:00**',
    );
    expect(lineSummaryOf({ title: ' \n ', body: 'Body' })).toBe('Body');
  });

  it('cuts a long first line to the summary limit', () => {
    const summary = lineSummaryOf({ title: null, body: 'x'.repeat(500) });
    expect([...summary]).toHaveLength(LINE_SUMMARY_MAX);
    expect(summary.endsWith('…')).toBe(true);
    expect(lineSummaryOf({ title: null, body: 'y'.repeat(LINE_SUMMARY_MAX) })).toBe(
      'y'.repeat(LINE_SUMMARY_MAX),
    );
  });
});
