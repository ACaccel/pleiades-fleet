import { describe, expect, it } from 'vitest';
import {
  ENTERTAINMENT_COMMANDS,
  FEATURES,
  GUILD_SETTINGS_SCHEMA_VERSION,
  defaultGuildSettings,
  guildSettingsSchema,
  normalizeGuildSettings,
  UPGRADABLE_GUILD_SETTINGS_VERSIONS,
  upgradeGuildSettings,
  type OperatorCapabilities,
} from '../../../src/core/guild-settings';
const capabilities: OperatorCapabilities = {
  features: Object.fromEntries(FEATURES.map((feature) => [feature, true])) as Record<
    (typeof FEATURES)[number],
    boolean
  >,
  socialProviders: ['x'],
  maxRandomProbability: 0.05,
  minCooldownSeconds: 2,
  maxPreviewUrls: 5,
};
/** A record missing the sections the schema prefaults. */
const withoutDefaultedSections = () => {
  const {
    general: _general,
    entertainment: _entertainment,
    moderationVote: _moderation,
    ...legacy
  } = defaultGuildSettings(capabilities);
  return legacy;
};
describe('guild settings model', () => {
  it('preserves current earthquake choices and validates optional resources', () => {
    const settings = defaultGuildSettings(capabilities);
    settings.earthquake = {
      alertsEnabled: true,
      reportsEnabled: false,
      channelId: '400000000000000001',
      roleId: null,
    };
    expect(normalizeGuildSettings(settings).earthquake).toEqual(settings.earthquake);
    expect(() =>
      normalizeGuildSettings({
        ...settings,
        earthquake: { ...settings.earthquake, roleId: 'invalid' },
      }),
    ).toThrow();
  });
  it('fills defaulted sections with inherited locale and independent command defaults', () => {
    const normalized = normalizeGuildSettings(withoutDefaultedSections());
    expect(normalized.general).toEqual({ language: 'inherit', timeZone: null });
    expect(normalized.moderationVote).toEqual({
      thresholdMode: 'fixed',
      threshold: 5,
      activeRatioPercent: 30,
      voteWindowSeconds: 60,
      durationMinutes: 1,
      voterRoleIds: [],
    });
    expect(Object.keys(normalized.entertainment)).toEqual([...ENTERTAINMENT_COMMANDS]);
    for (const command of ENTERTAINMENT_COMMANDS)
      expect(normalized.entertainment[command]).toEqual({ enabled: true, cooldownSeconds: 0 });
    normalized.entertainment.gay.cooldownSeconds = 10;
    expect(normalized.entertainment.give_score.cooldownSeconds).toBe(0);
    expect(
      normalizeGuildSettings(withoutDefaultedSections()).entertainment.gay.cooldownSeconds,
    ).toBe(0);
  });
  it('ignores the retired random_restaurant preference on read', () => {
    const base = defaultGuildSettings(capabilities);
    const stored = {
      ...base,
      entertainment: {
        ...base.entertainment,
        gay: { enabled: false, cooldownSeconds: 5 },
        random_restaurant: { enabled: false, cooldownSeconds: 30 },
      },
    };
    for (const normalized of [
      normalizeGuildSettings(stored),
      upgradeGuildSettings(GUILD_SETTINGS_SCHEMA_VERSION, stored),
    ]) {
      expect(normalized.entertainment).not.toHaveProperty('random_restaurant');
      expect(normalized.entertainment.gay).toEqual({ enabled: false, cooldownSeconds: 5 });
    }
    expect(stored.entertainment.random_restaurant.cooldownSeconds).toBe(30);
    expect(() =>
      normalizeGuildSettings({
        ...stored,
        entertainment: { ...stored.entertainment, unknown_command: { enabled: true } },
      }),
    ).toThrow();
  });
  it.each(['Asia/Taipei', 'Europe/London', 'UTC'])('accepts the IANA time zone %s', (timeZone) => {
    const settings = defaultGuildSettings(capabilities);
    settings.general = { language: 'zh-TW', timeZone };
    expect(normalizeGuildSettings(settings).general).toEqual({ language: 'zh-TW', timeZone });
  });
  it.each(['Mars/Olympus', '+08:00', 'UTC+8', '', ' Asia/Taipei'])(
    'rejects invalid time zone %s early',
    (timeZone) => {
      const settings = defaultGuildSettings(capabilities);
      settings.general.timeZone = timeZone;
      expect(guildSettingsSchema.safeParse(settings).success).toBe(false);
    },
  );
  it('rejects unknown commands, fractional cooldowns and out-of-range vote policies', () => {
    const settings = defaultGuildSettings(capabilities);
    expect(
      guildSettingsSchema.safeParse({
        ...settings,
        entertainment: {
          ...settings.entertainment,
          unknown: { enabled: true, cooldownSeconds: 0 },
        },
      }).success,
    ).toBe(false);
    settings.entertainment.gay.cooldownSeconds = 0.5;
    expect(guildSettingsSchema.safeParse(settings).success).toBe(false);
    settings.entertainment.gay.cooldownSeconds = 0;
    for (const moderationVote of [
      { ...settings.moderationVote, threshold: 1 },
      { ...settings.moderationVote, threshold: 51 },
      { ...settings.moderationVote, voteWindowSeconds: 9 },
      { ...settings.moderationVote, voteWindowSeconds: 601 },
      { ...settings.moderationVote, durationMinutes: 6 },
      { ...settings.moderationVote, voterRoleIds: ['foreign'] },
      { ...settings.moderationVote, thresholdMode: 'weighted' },
      { ...settings.moderationVote, activeRatioPercent: 0 },
      { ...settings.moderationVote, activeRatioPercent: 101 },
      { ...settings.moderationVote, activeRatioPercent: 12.5 },
    ])
      expect(guildSettingsSchema.safeParse({ ...settings, moderationVote }).success).toBe(false);
  });
  it('bounds thread vote settings', () => {
    const settings = defaultGuildSettings(capabilities);
    for (const threadVote of [
      { ...settings.threadVote, threshold: 1 },
      { ...settings.threadVote, threshold: 51 },
      { ...settings.threadVote, activeRatioPercent: 0 },
      { ...settings.threadVote, voteWindowMinutes: 0 },
      { ...settings.threadVote, voteWindowMinutes: 1441 },
      { ...settings.threadVote, banDurationHours: 0 },
      { ...settings.threadVote, banDurationHours: 169 },
      { ...settings.threadVote, banDurationHours: 1.5 },
      { ...settings.threadVote, voterRoleIds: ['foreign'] },
      { ...settings.threadVote, thresholdMode: 'weighted' },
    ])
      expect(guildSettingsSchema.safeParse({ ...settings, threadVote }).success).toBe(false);
    expect(
      guildSettingsSchema.safeParse({
        ...settings,
        threadVote: { ...settings.threadVote, voteWindowMinutes: 1440, banDurationHours: 168 },
      }).success,
    ).toBe(true);
  });
  it('bounds publisher roles', () => {
    const settings = defaultGuildSettings(capabilities);
    for (const publisherRoleIds of [['foreign'], Array(26).fill('400000000000000001')])
      expect(
        guildSettingsSchema.safeParse({ ...settings, announcements: { publisherRoleIds } }).success,
      ).toBe(false);
  });
  it('fills a missing reviewer section when a record is read as current', () => {
    // The section is prefaulted, so a strict parse fills it rather than failing.
    expect(
      normalizeGuildSettings(
        (({ threadManagement: _section, ...stored }) => stored)(defaultGuildSettings(capabilities)),
      ).threadManagement,
    ).toEqual({
      claimReviewerUserIds: [],
      claimReviewerRoleIds: [],
    });
  });
  it('bounds and validates claim reviewer lists', () => {
    const settings = defaultGuildSettings(capabilities);
    const lists = [
      ['foreign'],
      Array(26).fill('400000000000000001'),
      ['400000000000000001', '400000000000000001'],
    ];
    for (const list of lists) {
      for (const key of ['claimReviewerUserIds', 'claimReviewerRoleIds'])
        expect(
          guildSettingsSchema.safeParse({
            ...settings,
            threadManagement: { ...settings.threadManagement, [key]: list },
          }).success,
        ).toBe(false);
    }
    expect(
      guildSettingsSchema.safeParse({
        ...settings,
        threadManagement: {
          claimReviewerUserIds: Array.from({ length: 25 }, (_, i) => `4000000000000000${10 + i}`),
          claimReviewerRoleIds: ['400000000000000001'],
        },
      }).success,
    ).toBe(true);
  });
});

describe('guild settings upgrades', () => {
  it('reads current records as saved, including a provider opt-out', () => {
    const stored = defaultGuildSettings(capabilities);
    stored.socialPreview.providers = [];
    expect(upgradeGuildSettings(GUILD_SETTINGS_SCHEMA_VERSION, stored)).toEqual(stored);
  });

  it.each([1, 5, 9])('refuses version %s, which this release no longer upgrades', (version) => {
    expect(UPGRADABLE_GUILD_SETTINGS_VERSIONS).not.toContain(version);
    expect(() => upgradeGuildSettings(version, defaultGuildSettings(capabilities))).toThrow(
      `Guild settings schema version ${String(version)} cannot be upgraded`,
    );
  });
});
