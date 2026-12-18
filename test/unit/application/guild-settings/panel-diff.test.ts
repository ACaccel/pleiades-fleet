import { describe, expect, it } from 'vitest';
import { cloneSettings, type GuildSettings } from '../../../../src/core/guild-settings';
import {
  boundedPanelLines,
  previewSettingsChanges,
  settingsFieldLabel,
  summarizeSettingsList,
  type SettingsDiffResources,
  type SettingsDiffTranslate,
} from '../../../../src/application/guild-settings/panel-diff';
import { PANEL_IDS, fullSettings } from '../../../fixtures/settings-panel';

/** Returns the key and, when given, its parameters, so assertions see the routing. */
const t: SettingsDiffTranslate = (key, params) =>
  params === undefined ? key : `${key}${JSON.stringify(params)}`;

const resources = (overrides: Partial<SettingsDiffResources> = {}): SettingsDiffResources => ({
  visibleChannelIds: new Set([PANEL_IDS.channel]),
  availableRoleIds: new Set([PANEL_IDS.role]),
  memberIds: new Set([PANEL_IDS.member]),
  manager: true,
  ...overrides,
});

describe('settingsFieldLabel', () => {
  it.each([
    ['features.auto_reply.enabled', 'feature.auto_reply'],
    ['features.auto_reply.mode', 'feature.auto_reply · field.scope_mode'],
    ['features.auto_reply.channelIds', 'feature.auto_reply · field.allowed'],
    ['features.auto_reply.excludedChannelIds', 'feature.auto_reply · field.excluded'],
    ['features.auto_reply.unknown', 'unknown_setting'],
    ['features.not_a_feature.enabled', 'unknown_setting'],
    ['entertainment.gay.enabled', 'entertainment_command.gay · enabled'],
    ['entertainment.gay.cooldownSeconds', 'entertainment_command.gay · cooldown'],
    ['entertainment.gay.other', 'unknown_setting'],
    ['earthquake.alertsEnabled', 'parameter.alertsEnabled'],
    ['earthquake.channelId', 'parameter.earthquakeChannelId'],
    ['earthquake.roleId', 'parameter.earthquakeRoleId'],
    ['earthquake.other', 'unknown_setting'],
    ['personas.items', 'entry.personas'],
    ['personas.cooldownMinutes', 'parameter.personaCooldownMinutes'],
    ['personas.other', 'unknown_setting'],
    ['profileRotation.profiles', 'entry.profile_rotation'],
    ['profileRotation.enabled', 'entry.profile_rotation · field.switch'],
    ['profileRotation.startDate', 'parameter.rotation_startDate'],
    ['profileRotation.other', 'unknown_setting'],
    ['general.timeZone', 'parameter.timeZone'],
    ['general.other', 'unknown_setting'],
    ['moderationVote.voterRoleIds', 'parameter.voterRoleIds'],
    ['moderationVote.other', 'unknown_setting'],
    ['threadVote.banDurationSeconds', 'feature.thread_vote · parameter.banDurationSeconds'],
    ['threadVote.other', 'unknown_setting'],
    ['announcements.publisherRoleIds', 'parameter.publisherRoleIds'],
    ['threadManagement.claimReviewerUserIds', 'field.reviewer_users'],
    ['threadManagement.claimReviewerRoleIds', 'field.reviewer_roles'],
    ['access.mode', 'audience'],
    ['access.roleIds', 'roles'],
    ['access.categories', 'grants'],
    ['access.other', 'unknown_setting'],
    ['channels.giveaway', 'destination.giveaway'],
    ['channels.other', 'unknown_setting'],
    ['autoReply.probability', 'parameter.probability'],
    ['autoReply.other', 'unknown_setting'],
    ['socialPreview.providers', 'parameter.providers'],
    ['socialPreview.other', 'unknown_setting'],
    ['nothing.here', 'unknown_setting'],
    ['general.language.extra.deeper', 'unknown_setting'],
  ])('labels %s as %s', (path, expected) => {
    expect(settingsFieldLabel(path, t)).toBe(expected);
  });
});

describe('summarizeSettingsList and boundedPanelLines', () => {
  it('shows not-set for an empty list and counts entries beyond the eighth', () => {
    expect(summarizeSettingsList([], t)).toBe('not_set');
    expect(summarizeSettingsList(['a', 'b'], t)).toBe('a, b');
    const many = Array.from({ length: 10 }, (_, index) => `v${index}`);
    expect(summarizeSettingsList(many, t)).toBe(
      `${many.slice(0, 8).join(', ')}, more_items{"count":2}`,
    );
  });

  it('keeps every line that fits and reports how many were left out', () => {
    expect(boundedPanelLines(['one', 'two'], t)).toBe('one\ntwo');
    expect(boundedPanelLines(['aaaa', 'bbbb', 'cccc'], t, 40)).toBe('aaaa\nbbbb\ncccc');
    expect(boundedPanelLines(['aaaa', 'bbbb', 'cccc'], t, 36)).toBe(
      'aaaa\npreview_truncated{"count":2}',
    );
  });

  it('uses the given truncation key and drops every line when none fits', () => {
    expect(boundedPanelLines(['x'.repeat(50), 'y'], t, 10, 'custom')).toBe('custom{"count":2}');
  });
});

describe('previewSettingsChanges value rendering', () => {
  const preview = (
    path: string,
    mutate: (settings: GuildSettings) => void,
    resource: SettingsDiffResources = resources(),
  ): string => {
    const before = fullSettings();
    const after = cloneSettings(before);
    mutate(after);
    return previewSettingsChanges(before, after, [path], t, resource);
  };
  const diff = (field: string, before: string, after: string): string =>
    `diff${JSON.stringify({ field, before, after })}`;

  it('reports no changes for an empty path list', () => {
    expect(previewSettingsChanges(fullSettings(), fullSettings(), [], t, resources())).toBe(
      'no_changes',
    );
  });

  it('renders booleans, plain numbers and percentages', () => {
    expect(preview('autoReply.dice', (s) => void (s.autoReply.dice = false))).toBe(
      diff('unknown_setting', 'enabled', 'disabled').replace('unknown_setting', 'parameter.dice'),
    );
    expect(
      preview('autoReply.probability', (s) => void (s.autoReply.probability = 0.0125)),
    ).toContain('"after":"1.25%"');
    expect(
      preview(
        'moderationVote.activeRatioPercent',
        (s) => void (s.moderationVote.activeRatioPercent = 40),
      ),
    ).toContain('"after":"40%"');
    expect(
      preview('autoReply.cooldownSeconds', (s) => void (s.autoReply.cooldownSeconds = 30)),
    ).toContain('"after":"30"');
  });

  it('lists personas and rotation profiles by escaped name', () => {
    const result = preview('personas.items', (s) => {
      s.personas.items = [{ ...s.personas.items[0]!, name: '*Star*' }];
    });
    expect(result).toContain('Tomori');
    expect(result).toContain('\\\\*Star\\\\*');
    expect(
      preview('profileRotation.profiles', (s) => void (s.profileRotation.profiles = [])),
    ).toContain('"after":"not_set"');
  });

  it('renders rotation dates as text and an unset date as not set', () => {
    expect(
      preview(
        'profileRotation.startDate',
        (s) => void (s.profileRotation.startDate = '2026-05-01'),
      ),
    ).toContain('"before":"not_set","after":"2026-05-01"');
    expect(
      preview('profileRotation.endDate', (s) => {
        s.profileRotation.startDate = '2026-05-01';
        s.profileRotation.endDate = null;
      }),
    ).toContain('"after":"not_set"');
  });

  it('hides channels, roles and members the operator cannot see', () => {
    const channels = preview('features.auto_reply.channelIds', (s) => {
      s.features.auto_reply.channelIds = [PANEL_IDS.channel, PANEL_IDS.hiddenChannel];
    });
    expect(channels).toContain(`<#${PANEL_IDS.channel}>, hidden_resource`);

    const roles = (manager: boolean): string =>
      preview(
        'access.roleIds',
        (s) => void (s.access.roleIds = [PANEL_IDS.role]),
        resources({ manager }),
      );
    expect(roles(true)).toContain(`<@&${PANEL_IDS.role}>`);
    expect(roles(false)).toContain('hidden_resource');

    const members = (manager: boolean, visible: boolean): string =>
      preview(
        'threadManagement.claimReviewerUserIds',
        (s) => void (s.threadManagement.claimReviewerUserIds = [PANEL_IDS.member]),
        resources({ manager, memberIds: new Set(visible ? [PANEL_IDS.member] : []) }),
      );
    expect(members(true, true)).toContain(`<@${PANEL_IDS.member}>`);
    expect(members(true, false)).toContain('hidden_resource');
    expect(members(false, true)).toContain('hidden_resource');
  });

  it('translates access categories, providers and falls back for other arrays', () => {
    expect(
      preview('access.categories', (s) => void (s.access.categories = ['giveaways'])),
    ).toContain('grant.giveaways');
    expect(
      preview('socialPreview.providers', (s) => void (s.socialPreview.providers = ['pixiv'])),
    ).toContain('provider.pixiv');
    const settings = fullSettings();
    const unknownArray = cloneSettings(settings);
    (unknownArray as unknown as { autoReply: { keywords: unknown } }).autoReply.keywords = ['x'];
    expect(
      previewSettingsChanges(settings, unknownArray, ['autoReply.keywords'], t, resources()),
    ).toContain('"after":"unknown_setting"');
  });

  it('renders string settings by their kind', () => {
    expect(preview('general.language', (s) => void (s.general.language = 'zh-TW'))).toContain(
      'language.zh-TW',
    );
    expect(preview('general.timeZone', (s) => void (s.general.timeZone = 'Asia/Taipei'))).toContain(
      '"after":"Asia/Taipei"',
    );
    const role = (manager: boolean): string =>
      preview(
        'earthquake.roleId',
        (s) => void (s.earthquake.roleId = PANEL_IDS.role),
        resources({ manager }),
      );
    expect(role(true)).toContain(`<@&${PANEL_IDS.role}>`);
    expect(role(false)).toContain('hidden_resource');
    expect(
      preview('earthquake.channelId', (s) => void (s.earthquake.channelId = PANEL_IDS.channel)),
    ).toContain(`<#${PANEL_IDS.channel}>`);
    expect(
      preview('channels.debug', (s) => void (s.channels.debug = PANEL_IDS.hiddenChannel)),
    ).toContain('hidden_resource');
    expect(preview('access.mode', (s) => void (s.access.mode = 'everyone'))).toContain(
      'mode.everyone',
    );
    expect(
      preview(
        'moderationVote.thresholdMode',
        (s) => void (s.moderationVote.thresholdMode = 'dynamic'),
      ),
    ).toContain('threshold_mode.dynamic');
    expect(
      preview('features.auto_reply.mode', (s) => void (s.features.auto_reply.mode = 'allowlist')),
    ).toContain('scope_mode.allowlist');
    expect(
      preview(
        'socialPreview.originalMessageStrategy',
        (s) => void (s.socialPreview.originalMessageStrategy = 'leave'),
      ),
    ).toContain('strategies.leave');
  });

  it('never prints a value of an unrecognised string field', () => {
    const before = fullSettings();
    const after = cloneSettings(before) as unknown as { autoReply: { keywords: unknown } };
    after.autoReply.keywords = 'secret';
    expect(
      previewSettingsChanges(
        before,
        after as unknown as GuildSettings,
        ['autoReply.keywords'],
        t,
        resources(),
      ),
    ).not.toContain('secret');
    expect(
      previewSettingsChanges(
        before,
        after as unknown as GuildSettings,
        ['autoReply.keywords'],
        t,
        resources(),
      ),
    ).toContain('"after":"unknown_setting"');
  });
});
