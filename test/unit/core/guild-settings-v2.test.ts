import { describe, expect, it } from 'vitest';
import {
  ENTERTAINMENT_COMMANDS,
  FEATURES,
  GUILD_SETTINGS_SCHEMA_VERSION,
  defaultGuildSettings,
  guildSettingsSchema,
  normalizeGuildSettings,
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
const legacySettings = () => {
  const {
    general: _general,
    entertainment: _entertainment,
    moderationVote: _moderation,
    ...legacy
  } = defaultGuildSettings(capabilities);
  return legacy;
};
describe('guild settings v2 model', () => {
  it.each([1, 2, 3])(
    'upgrades version %s with independent, disabled earthquake preferences',
    (version) => {
      const { earthquake: _earthquake, ...stored } = defaultGuildSettings(capabilities);
      const upgraded = upgradeGuildSettings(version, stored);
      expect(upgraded.earthquake).toEqual({
        alertsEnabled: false,
        reportsEnabled: false,
        channelId: null,
        roleId: null,
      });
      upgraded.earthquake.alertsEnabled = true;
      expect(upgradeGuildSettings(version, stored).earthquake.alertsEnabled).toBe(false);
    },
  );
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
  it('normalizes old payloads with inherited locale and independent command defaults', () => {
    const normalized = normalizeGuildSettings(legacySettings());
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
    expect(normalizeGuildSettings(legacySettings()).entertainment.gay.cooldownSeconds).toBe(0);
  });
  it.each([1, 2, 3])('removes the retired targeted-reply flag from version %s', (version) => {
    const stored = version === 1 ? legacySettings() : defaultGuildSettings(capabilities);
    const old = { ...stored, autoReply: { ...stored.autoReply, lucky: true } };
    const normalized = upgradeGuildSettings(version, old);
    expect(normalized.autoReply).not.toHaveProperty('lucky');
    expect(normalized.autoReply.random).toBe(true);
    expect(old.autoReply.lucky).toBe(true);
    expect(normalizeGuildSettings(old).autoReply).not.toHaveProperty('lucky');
    expect(() =>
      normalizeGuildSettings({
        ...old,
        autoReply: { ...old.autoReply, unknown: true },
      }),
    ).toThrow();
  });
  it('ignores the retired random_restaurant preference at every stored version', () => {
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
      upgradeGuildSettings(9, stored),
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
});

describe('guild settings v3 upgrade', () => {
  it('adds the gallery providers to records stored before version 3, once', () => {
    const stored = defaultGuildSettings(capabilities);
    stored.socialPreview.providers = ['x', 'wnacg'];
    expect(upgradeGuildSettings(2, stored).socialPreview.providers).toEqual([
      'x',
      'wnacg',
      'nhentai',
      'ehentai',
    ]);
    expect(upgradeGuildSettings(1, legacySettings()).socialPreview.providers).toEqual([
      'x',
      'nhentai',
      'wnacg',
      'ehentai',
    ]);
  });

  it('leaves current records as saved, including an opt-out', () => {
    const stored = defaultGuildSettings(capabilities);
    stored.socialPreview.providers = [];
    expect(upgradeGuildSettings(10, stored).socialPreview.providers).toEqual([]);
  });
});

describe('guild settings v10 upgrade', () => {
  it.each([3, 4, 5, 6, 7, 8, 9])('adds the E-Hentai provider once for version %s', (version) => {
    const stored = defaultGuildSettings(capabilities);
    stored.socialPreview.providers = ['x', 'nhentai'];
    expect(upgradeGuildSettings(version, stored).socialPreview.providers).toEqual([
      'x',
      'nhentai',
      'ehentai',
    ]);
  });

  it('does not duplicate a provider already selected', () => {
    const stored = defaultGuildSettings(capabilities);
    stored.socialPreview.providers = ['ehentai', 'x'];
    expect(upgradeGuildSettings(9, stored).socialPreview.providers).toEqual(['ehentai', 'x']);
  });

  it('keeps a later removal on a version 10 record', () => {
    const stored = defaultGuildSettings(capabilities);
    stored.socialPreview.providers = ['nhentai'];
    expect(upgradeGuildSettings(10, stored).socialPreview.providers).toEqual(['nhentai']);
  });
});

describe('guild settings v5 upgrade', () => {
  const version4 = () => {
    const stored = defaultGuildSettings(capabilities);
    const {
      thresholdMode: _mode,
      activeRatioPercent: _ratio,
      ...moderationVote
    } = stored.moderationVote;
    return { ...stored, moderationVote: { ...moderationVote, threshold: 7 } };
  };
  it.each([1, 2, 3, 4])(
    'keeps the fixed /ban_user threshold for records stored under version %s',
    (version) => {
      const upgraded = upgradeGuildSettings(version, version === 1 ? legacySettings() : version4());
      expect(upgraded.moderationVote).toMatchObject({
        thresholdMode: 'fixed',
        activeRatioPercent: 30,
      });
      if (version !== 1) expect(upgraded.moderationVote.threshold).toBe(7);
    },
  );
  it('rejects a version 4 record read as current', () => {
    expect(() => normalizeGuildSettings(version4())).toThrow();
  });
  it('leaves current records as saved', () => {
    const stored = defaultGuildSettings(capabilities);
    stored.moderationVote.thresholdMode = 'dynamic';
    stored.moderationVote.activeRatioPercent = 55;
    expect(upgradeGuildSettings(5, stored).moderationVote).toEqual(stored.moderationVote);
  });
});

describe('guild settings v6 upgrade', () => {
  const version5 = () => {
    const stored = defaultGuildSettings(capabilities);
    const { thread_vote: _threadVote, ...features } = stored.features;
    const { threadVote: _settings, ...rest } = stored;
    return {
      ...rest,
      features: {
        ...features,
        thread_management: { ...features.thread_management, enabled: false },
      },
    };
  };
  it.each([1, 2, 3, 4, 5])('opens thread votes for records stored under version %s', (version) => {
    const upgraded = upgradeGuildSettings(version, version === 1 ? legacySettings() : version5());
    expect(upgraded.features.thread_vote).toEqual({
      enabled: true,
      mode: 'all',
      channelIds: [],
      excludedChannelIds: [],
    });
    expect(upgraded.threadVote).toEqual({
      thresholdMode: 'dynamic',
      threshold: 5,
      activeRatioPercent: 30,
      voteWindowMinutes: 10,
      banDurationHours: 24,
      voterRoleIds: [],
    });
  });
  it('keeps thread management and an existing thread vote choice independent', () => {
    const stored = version5();
    expect(upgradeGuildSettings(5, stored).features.thread_management.enabled).toBe(false);
    const current = defaultGuildSettings(capabilities);
    current.features.thread_vote.enabled = false;
    expect(upgradeGuildSettings(6, current).features.thread_vote.enabled).toBe(false);
  });
  it('rejects a version 5 record read as current', () => {
    expect(() => normalizeGuildSettings(version5())).toThrow();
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
});

describe('guild settings v7 upgrade', () => {
  const version6 = (threadVote: Record<string, unknown>) => ({
    ...defaultGuildSettings(capabilities),
    threadVote,
  });
  const { banDurationHours: _hours, ...storedThreadVote } =
    defaultGuildSettings(capabilities).threadVote;
  it('adds the 24-hour vote ban duration to a version 6 record', () => {
    expect(upgradeGuildSettings(6, version6(storedThreadVote)).threadVote.banDurationHours).toBe(
      24,
    );
  });
  it('keeps the other thread vote choices and an existing duration', () => {
    const choices = { ...storedThreadVote, threshold: 9, voteWindowMinutes: 60 };
    expect(upgradeGuildSettings(6, version6(choices)).threadVote).toEqual({
      ...choices,
      banDurationHours: 24,
    });
    expect(
      upgradeGuildSettings(6, version6({ ...choices, banDurationHours: 72 })).threadVote
        .banDurationHours,
    ).toBe(72);
  });
  it('rejects a version 6 record read as current', () => {
    expect(() => normalizeGuildSettings(version6(storedThreadVote))).toThrow();
  });
});

describe('guild settings v8 upgrade', () => {
  const version7 = () => {
    const { announcements: _announcements, ...stored } = defaultGuildSettings(capabilities);
    const { announcements: _feature, ...features } = stored.features;
    return { ...stored, features };
  };
  it.each([1, 2, 3, 4, 5, 6, 7])(
    'opens announcements with no publisher roles for version %s',
    (version) => {
      const upgraded = upgradeGuildSettings(version, version === 1 ? legacySettings() : version7());
      expect(upgraded.features.announcements).toEqual({
        enabled: true,
        mode: 'all',
        channelIds: [],
        excludedChannelIds: [],
      });
      expect(upgraded.announcements).toEqual({ publisherRoleIds: [] });
    },
  );
  it('keeps a stored announcement switch and publisher roles', () => {
    const stored = defaultGuildSettings(capabilities);
    stored.features.announcements.enabled = false;
    stored.announcements.publisherRoleIds = ['400000000000000001'];
    const upgraded = upgradeGuildSettings(7, stored);
    expect(upgraded.features.announcements.enabled).toBe(false);
    expect(upgraded.announcements.publisherRoleIds).toEqual(['400000000000000001']);
  });
  it('keeps the rest of a version 7 record unchanged', () => {
    const stored = version7();
    stored.threadVote.banDurationHours = 72;
    stored.features.thread_vote.enabled = false;
    const upgraded = upgradeGuildSettings(7, stored);
    expect(upgraded.threadVote.banDurationHours).toBe(72);
    expect(upgraded.features.thread_vote.enabled).toBe(false);
  });
  it('rejects a version 7 record read as current and bounds publisher roles', () => {
    expect(() => normalizeGuildSettings(version7())).toThrow();
    const settings = defaultGuildSettings(capabilities);
    for (const publisherRoleIds of [['foreign'], Array(26).fill('400000000000000001')])
      expect(
        guildSettingsSchema.safeParse({ ...settings, announcements: { publisherRoleIds } }).success,
      ).toBe(false);
  });
});

describe('guild settings v9 upgrade', () => {
  const version8 = () => {
    const { threadManagement: _threadManagement, ...stored } = defaultGuildSettings(capabilities);
    return stored;
  };
  it.each([1, 2, 3, 4, 5, 6, 7, 8])('adds empty claim reviewer lists for version %s', (version) => {
    const upgraded = upgradeGuildSettings(version, version === 1 ? legacySettings() : version8());
    expect(upgraded.threadManagement).toEqual({
      claimReviewerUserIds: [],
      claimReviewerRoleIds: [],
    });
  });
  it('keeps the rest of a version 8 record unchanged', () => {
    const stored = version8();
    stored.announcements.publisherRoleIds = ['400000000000000001'];
    stored.features.thread_management.enabled = false;
    stored.threadVote.banDurationHours = 72;
    const upgraded = upgradeGuildSettings(8, stored);
    const { threadManagement: _added, socialPreview, ...rest } = upgraded;
    const { socialPreview: storedPreview, ...storedRest } = stored;
    expect(rest).toEqual(storedRest);
    expect(socialPreview).toEqual({
      ...storedPreview,
      providers: [...storedPreview.providers, 'ehentai'],
    });
  });
  it('fills a missing reviewer section when a record is read as current', () => {
    // The section is prefaulted, so a strict parse fills it rather than failing.
    expect(normalizeGuildSettings(version8()).threadManagement).toEqual({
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
