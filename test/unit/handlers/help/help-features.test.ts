import { ComponentType, PermissionFlagsBits, PermissionsBitField, type User } from 'discord.js';
import { describe, expect, it } from 'vitest';

import {
  FEATURES,
  defaultGuildSettings,
  type GuildSettings,
  type GuildSettingsSnapshot,
  type OperatorCapabilities,
} from '../../../../src/core/guild-settings';
import type { Command } from '../../../../src/handlers/commands/command';
import { buildCategoryPage } from '../../../../src/handlers/commands/help/help-category-page';
import { buildFeaturesPage } from '../../../../src/handlers/commands/help/help-features-page';
import {
  HELP_FEATURES,
  resolveHelpFeatures,
  type HelpFeatureEntry,
  type HelpFeatureSource,
} from '../../../../src/handlers/commands/help/help-features';
import { buildHelpOverview } from '../../../../src/handlers/commands/help/help-overview';
import { helpViewerOf } from '../../../../src/handlers/commands/help/help-viewer';
import { V2_MAX_TEXT_LENGTH, v2Edit } from '../../../../src/infra/discord/v2';
import { buildFakeBot, echoTranslatorWithParams } from '../../../fixtures/discord/bot-fake';
import { echoTranslator } from '../../../fixtures/runtime';
import { expectV2Edit } from '../../../helpers/v2-edit';
import { ofType, texts } from '../../../fixtures/discord/v2-card';
import en from '../../../../src/i18n/locales/en/replies.json';
import zh from '../../../../src/i18n/locales/zh-TW/replies.json';

const GUILD = '100000000000000001';
const CHANNEL = '100000000000000002';
const ROLE = '100000000000000003';

const capabilities: OperatorCapabilities = {
  earthquake: { alerts: true, reports: true },
  features: Object.fromEntries(FEATURES.map((feature) => [feature, true])) as Record<
    (typeof FEATURES)[number],
    boolean
  >,
  socialProviders: ['twitter', 'threads', 'nhentai'],
  maxRandomProbability: 1,
  minCooldownSeconds: 0,
  maxPreviewUrls: 5,
};

/** Every governed feature on, as a server that opted into all of them. */
const allOn = (): GuildSettings => {
  const settings = defaultGuildSettings(capabilities);
  return {
    ...settings,
    features: {
      ...settings.features,
      social_preview: { ...settings.features.social_preview, enabled: true },
      auto_reply: { ...settings.features.auto_reply, enabled: true },
    },
    autoReply: { ...settings.autoReply, random: false },
    earthquake: { alertsEnabled: true, reportsEnabled: false, channelId: CHANNEL, roleId: ROLE },
  };
};

const source = (
  settings: GuildSettings | undefined,
  overrides: Partial<HelpFeatureSource> = {},
): HelpFeatureSource => ({
  declared: ['social_preview', 'gallery_reader', 'auto_reply', 'earthquake'],
  settings: {
    capabilities,
    get: (guildId) =>
      settings === undefined || guildId !== GUILD
        ? undefined
        : ({ guildId, settings } as unknown as GuildSettingsSnapshot),
  },
  guildId: GUILD,
  galleryReader: true,
  canManage: false,
  ...overrides,
});

const keysOf = (entries: readonly HelpFeatureEntry[]) => entries.map((entry) => entry.feature);

describe('resolveHelpFeatures', () => {
  it('lists what the server has on, with the facts its page shows', () => {
    const entries = resolveHelpFeatures(source(allOn()));

    expect(keysOf(entries)).toEqual([
      'social_preview',
      'gallery_reader',
      'auto_reply',
      'earthquake',
    ]);
    expect(entries.every((entry) => entry.enabled && !entry.scoped)).toBe(true);
    const [preview, gallery, autoReply, earthquake] = entries;
    expect(preview?.facts[0]).toEqual({
      key: 'replies:help.fact.providers',
      providers: ['twitter', 'threads'],
    });
    expect(gallery?.facts).toEqual([{ key: 'replies:help.fact.sources', providers: ['nhentai'] }]);
    expect(autoReply?.facts.map((fact) => fact.key)).toEqual([
      'replies:help.fact.auto_reply_keywords',
      'replies:help.fact.auto_reply_dice',
    ]);
    expect(earthquake?.facts).toEqual([
      { key: 'replies:help.fact.earthquake_channel', params: { channel: `<#${CHANNEL}>` } },
      { key: 'replies:help.fact.earthquake_alerts_role', params: { role: `<@&${ROLE}>` } },
    ]);
  });

  it('hides what the server has off from members and marks it off for managers', () => {
    const settings = defaultGuildSettings(capabilities);

    expect(resolveHelpFeatures(source(settings))).toEqual([]);
    const managed = resolveHelpFeatures(source(settings, { canManage: true }));
    expect(keysOf(managed)).toEqual([
      'social_preview',
      'gallery_reader',
      'auto_reply',
      'earthquake',
    ]);
    expect(managed.every((entry) => !entry.enabled && entry.facts.length === 0)).toBe(true);
  });

  it('marks a feature limited to some channels', () => {
    const settings = allOn();
    const entries = resolveHelpFeatures(
      source({
        ...settings,
        features: {
          ...settings.features,
          auto_reply: { ...settings.features.auto_reply, excludedChannelIds: [CHANNEL] },
        },
      }),
    );

    expect(entries.find((entry) => entry.feature === 'auto_reply')?.scoped).toBe(true);
    expect(entries.find((entry) => entry.feature === 'social_preview')?.scoped).toBe(false);
  });

  it('leaves out what the deployment does not offer, even for managers', () => {
    const entries = resolveHelpFeatures(
      source(allOn(), {
        canManage: true,
        galleryReader: false,
        settings: {
          capabilities: {
            ...capabilities,
            earthquake: { alerts: false, reports: false },
            features: { ...capabilities.features, auto_reply: false },
            socialProviders: ['nhentai'],
          },
          get: () => ({ settings: allOn() }) as unknown as GuildSettingsSnapshot,
        },
      }),
    );

    expect(entries).toEqual([]);
  });

  it('shows no server feature in a DM or without stored settings', () => {
    expect(resolveHelpFeatures(source(allOn(), { guildId: null, canManage: true }))).toEqual([]);
    expect(resolveHelpFeatures(source(undefined, { canManage: true }))).toEqual([]);
    expect(resolveHelpFeatures(source(allOn(), { settings: undefined }))).toEqual([]);
  });

  it('always lists the chat features of bots without server settings', () => {
    const entries = resolveHelpFeatures(
      source(undefined, {
        declared: ['llm_chat', 'llm_auto_reply'],
        settings: undefined,
        guildId: null,
      }),
    );

    expect(keysOf(entries)).toEqual(['llm_chat', 'llm_auto_reply']);
    expect(entries.every((entry) => entry.enabled)).toBe(true);
  });
});

const handlers = new Map<string, Command>([
  ['give_score', { config: { name: 'give_score', category: 'fun' } } as unknown as Command],
]);
const render = (components: Parameters<typeof v2Edit>[0]) => expectV2Edit(v2Edit(components));
const menuValues = (components: ReturnType<typeof render>) =>
  (
    ofType(components, ComponentType.StringSelect)[0] as unknown as {
      options: { value: string; default?: boolean }[];
    }
  ).options;

describe('/help automatic features views', () => {
  const features = resolveHelpFeatures(source(allOn()));
  const off = resolveHelpFeatures(source(defaultGuildSettings(capabilities), { canManage: true }));

  it('summarises the features on the overview and offers their page in the menu', () => {
    const components = render(
      buildHelpOverview(handlers, echoTranslator(), {
        isAdmin: false,
        features: [...features.slice(0, 1), ...off.slice(2, 3)],
        botName: 'Bot',
      }),
    );

    const body = texts(components).join('\n');
    expect(body).toContain(
      '**replies:help.features.social_preview.name** replies:help.features.social_preview.summary',
    );
    expect(body).toContain(
      'replies:help.features.auto_reply.summary · ⚪ replies:help.feature_off',
    );
    expect(menuValues(components).map((option) => option.value)).toEqual([
      'overview',
      'features',
      'fun',
    ]);
  });

  it('explains each feature with its facts on its own page', () => {
    const components = render(
      buildFeaturesPage(handlers, echoTranslatorWithParams(), { isAdmin: false, features }),
    );

    const body = texts(components).join('\n');
    expect(body).toContain('### replies:help.features.gallery_reader.name');
    expect(body).toContain('replies:help.features.earthquake.details');
    expect(body).toContain(
      '• replies:help.fact.providers:{"providers":"replies:settings.provider.twitterreplies:help.list_separatorreplies:settings.provider.threads"}',
    );
    expect(body).not.toContain('replies:help.feature_off_hint');
    expect(body.length).toBeLessThanOrEqual(V2_MAX_TEXT_LENGTH);
    expect(menuValues(components).find((option) => option.default)?.value).toBe('features');
  });

  it('tells managers how to turn on a feature the server has off', () => {
    const components = render(
      buildFeaturesPage(handlers, echoTranslator(), { isAdmin: false, features: off }),
    );

    expect(texts(components).join('\n')).toContain('-# replies:help.feature_off_hint');
  });

  it('says so when no feature is left to explain', () => {
    const components = render(buildFeaturesPage(new Map(), echoTranslator(), { isAdmin: false }));

    expect(texts(components).join('\n')).toContain('replies:help.features_empty');
    expect(ofType(components, ComponentType.StringSelect)).toEqual([]);
  });

  it('keeps the features entry in the menu on a category page', () => {
    const components = render(
      buildCategoryPage(handlers, echoTranslator(), 'fun', { isAdmin: false, features }),
    );

    expect(menuValues(components).map((option) => option.value)).toContain('features');
  });
});

describe('/help automatic features catalog', () => {
  it.each(HELP_FEATURES)('%s has a name, summary and details in every locale', (feature) => {
    for (const catalog of [zh, en]) {
      const entry = (catalog.help.features as Record<string, Record<string, string> | undefined>)[
        feature
      ];
      expect(entry?.name && entry.summary && entry.details).toBeTruthy();
    }
  });
});

describe('helpViewerOf', () => {
  const settings = defaultGuildSettings(capabilities);
  const bot = (admin: boolean) =>
    buildFakeBot({
      helpFeatures: ['auto_reply', 'llm_chat'],
      guildSettings: source(settings).settings,
      galleryReader: undefined,
      isAdmin: () => admin,
    }).bot;
  const interaction = (manageGuild: boolean | null) => ({
    user: { id: 'member-1' } as User,
    guildId: GUILD,
    memberPermissions:
      manageGuild === null
        ? null
        : new PermissionsBitField(manageGuild ? PermissionFlagsBits.ManageGuild : 0n),
  });

  it('shows members only what the server has on', () => {
    const viewer = helpViewerOf(bot(false), interaction(false));

    expect(viewer.isAdmin).toBe(false);
    expect(keysOf(viewer.features ?? [])).toEqual(['llm_chat']);
  });

  it.each([
    ['a member with Manage Server', false, true],
    ['a bot admin', true, null],
  ] as const)('shows %s what the server could turn on', (_, admin, manageGuild) => {
    const viewer = helpViewerOf(bot(admin), interaction(manageGuild));

    expect(keysOf(viewer.features ?? [])).toEqual(['auto_reply', 'llm_chat']);
    expect(viewer.features?.[0]?.enabled).toBe(false);
  });
});
