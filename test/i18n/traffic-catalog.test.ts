/**
 * Every `replies:traffic.*` string the `/traffic` subcommands render resolves
 * in both locales with every placeholder filled, and each report is one V2
 * container with a gallery per dashboard image. The handler suites run an
 * echo translator, so a catalog typo or a missing plural form would otherwise
 * reach a member as a raw key.
 */
import path from 'node:path';

import { ComponentType } from 'discord.js';
import { describe, expect, it, vi } from 'vitest';

import { loadCatalogResources } from '../../src/core/i18n/catalog-loader';
import { I18NextTranslator } from '../../src/core/i18n/i18next-translator';
import Traffic from '../../src/handlers/commands/traffic';
import { fakeBot, fakeInteraction, fakeStatsRepo } from '../unit/handlers/traffic/report-fixtures';
import { ofType, texts, topLevel } from '../fixtures/discord/v2-card';

vi.mock('../../src/infra/graphics/image-loader', () => ({
  createImageLoader: () => ({ load: vi.fn(async () => null) }),
}));

const resources = loadCatalogResources({
  localesDir: path.resolve(__dirname, '../../src/i18n/locales'),
});

const CASES = [
  { subcommand: 'overview' },
  { subcommand: 'overview', values: { range: '24h' } },
  { subcommand: 'channel', channel: 'c1' },
  { subcommand: 'channel', channel: 'c2', values: { range: '365d' } },
  { subcommand: 'channel', channel: 'secret' },
  { subcommand: 'me' },
  { subcommand: 'user', values: { range: '90d' } },
  { subcommand: 'apps' },
  { subcommand: 'apps', app: 'bot-a' },
  { subcommand: 'emoji', values: { order: 'least' } },
  { subcommand: 'sticker' },
] as const;

describe.each(['en', 'zh-TW'] as const)('/traffic catalog in %s', (locale) => {
  it('resolves every rendered string', async () => {
    const translator = await I18NextTranslator.create(resources, locale);
    const problems: string[] = [];
    const t = (key: string, params?: Record<string, unknown>): string => {
      const text = translator.t(key, params as never, locale);
      if (text === key || text.includes('{{')) problems.push(`${key} -> ${text}`);
      return text;
    };
    for (const options of CASES) {
      const { interaction, replies: all } = fakeInteraction(options);
      await new Traffic().execute(interaction, fakeBot(fakeStatsRepo(), t));
      // A notice replaces the deleted public placeholder; count the answers only.
      const replies = all.filter((reply) => reply.deleted !== true);
      expect(replies, options.subcommand).toHaveLength(1);
      if (replies[0]?.components === undefined) continue;
      const components = topLevel(replies[0]);
      // Activity reports add the details image in a second gallery.
      const activity = ['overview', 'channel', 'me', 'user'].includes(options.subcommand);
      expect(ofType(components, ComponentType.MediaGallery), options.subcommand).toHaveLength(
        activity ? 2 : 1,
      );
      // The top messages open with a bold heading line, and each has a jump button.
      if (options.subcommand === 'overview') {
        expect(texts(components)[1]).toMatch(/^\*\*[^*]+\*\*$/);
        expect(ofType(components, ComponentType.Button).length).toBeGreaterThan(0);
      }
    }
    for (const options of [{ subcommand: 'overview' }, { subcommand: 'me' }] as const) {
      const { interaction } = fakeInteraction(options);
      await new Traffic().execute(interaction, fakeBot(fakeStatsRepo({ messages: 0 }), t));
    }
    expect(problems).toEqual([]);
  });
});
