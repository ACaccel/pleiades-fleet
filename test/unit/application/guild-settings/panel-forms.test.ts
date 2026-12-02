import { describe, expect, it } from 'vitest';
import { ChannelType, ComponentType } from 'discord.js';
import {
  CATEGORIES,
  GuildSettingsError,
  changedSettingsPaths,
  cloneSettings,
  defaultGuildSettings,
  type GuildSettings,
} from '../../../../src/core/guild-settings';
import type { PanelContext } from '../../../../src/application/guild-settings/panel-context';
import {
  SettingsInputError,
  expectedFieldTypes,
  readSubmission,
} from '../../../../src/application/guild-settings/panel-fields';
import {
  settingsForm,
  type SettingsForm,
} from '../../../../src/application/guild-settings/panel-forms';
import { PANEL_ENTRIES } from '../../../../src/application/guild-settings/panel-registry';
import { buildFormModal } from '../../../../src/application/guild-settings/panel-view';
import type { SettingsFormValues } from '../../../../src/application/guild-settings/session';
import {
  PANEL_IDS,
  fullCapabilities,
  managerActor,
  panelContext,
  panelSession,
  submission,
  type SubmittedField,
} from '../../../fixtures/settings-panel';

const FORM_IDS = PANEL_ENTRIES.flatMap((entry) => entry.forms);
const form = (id: string): SettingsForm => {
  const value = settingsForm(id);
  if (!value) throw new Error(`missing form ${id}`);
  return value;
};
/** Submit `values` through the form's own field types, as Discord would. */
const submit = (target: SettingsForm, values: SettingsFormValues, ctx: PanelContext) => {
  const types = expectedFieldTypes(target.fields(values, ctx));
  const fields: Record<string, SubmittedField> = {};
  for (const [id, type] of types) {
    const value = values[id] ?? (type === ComponentType.TextInput ? '' : []);
    fields[id] =
      type === ComponentType.TextInput
        ? { type, value: String(value) }
        : type === ComponentType.RadioGroup
          ? { type, value: String(value) }
          : { type: type as ComponentType.StringSelect, values: [...(value as string[])] };
  }
  return readSubmission(submission(fields), types);
};
const applied = (
  target: SettingsForm,
  values: SettingsFormValues,
  ctx: PanelContext = panelContext(),
): GuildSettings => {
  const draft = cloneSettings(ctx.committed);
  target.apply(draft, submit(target, values, ctx), ctx);
  return draft;
};

describe('settings forms', () => {
  it('names every form an entry refers to', () => {
    for (const id of FORM_IDS) expect(settingsForm(id)).toBeDefined();
    expect(settingsForm('scope-unknown')).toBeUndefined();
  });
  it.each(FORM_IDS)('%s fits one modal and round-trips current values unchanged', (id) => {
    const settings = defaultGuildSettings(fullCapabilities);
    settings.features.auto_reply.channelIds = [PANEL_IDS.channel];
    settings.channels.event = PANEL_IDS.channel;
    settings.earthquake.channelId = PANEL_IDS.channel;
    settings.moderationVote.voterRoleIds = [PANEL_IDS.role];
    settings.announcements.publisherRoleIds = [PANEL_IDS.role];
    settings.threadManagement.claimReviewerUserIds = [PANEL_IDS.member];
    settings.threadManagement.claimReviewerRoleIds = [PANEL_IDS.role];
    const ctx = panelContext({ settings });
    const target = form(id);
    const values = target.read(settings, ctx);
    const modal = buildFormModal(panelSession(), target, 'nonce12345678901', values, ctx).toJSON();
    expect(modal.components.length).toBeGreaterThan(0);
    expect(modal.components.length).toBeLessThanOrEqual(5);
    expect(modal.custom_id.length).toBeLessThanOrEqual(100);
    for (const label of modal.components)
      if (
        'component' in label &&
        'min_values' in label.component &&
        label.component.min_values === 0
      )
        expect(label.component.required).toBe(false);
    expect(changedSettingsPaths(settings, applied(target, values, ctx))).toEqual([]);
    expect(target.summary(settings, ctx).length).toBeGreaterThan(0);
  });
  it('refills a modal with what was submitted', () => {
    const target = form('auto_reply-rate');
    const ctx = panelContext();
    const json = buildFormModal(
      panelSession(),
      target,
      'n',
      { probability: '150', cooldown: '5' },
      ctx,
    ).toJSON();
    expect(JSON.stringify(json)).toContain('"value":"150"');
  });
});

describe('settings form validation', () => {
  it('names the field, range and typed value of a rejected number', () => {
    const target = form('auto_reply-rate');
    expect(() => applied(target, { probability: '150', cooldown: '5' })).toThrow(
      SettingsInputError,
    );
    try {
      applied(target, { probability: '150', cooldown: '5' });
    } catch (error) {
      expect(error).toMatchObject({ code: 'invalid', field: 'probability', value: '150' });
    }
    for (const bad of ['1e1', '0x10', '-1', '', '5abc'])
      expect(() => applied(target, { probability: bad, cooldown: '5' })).toThrow(
        SettingsInputError,
      );
  });
  it('stores percentages as fractions and integer cooldowns', () => {
    const draft = applied(form('auto_reply-rate'), { probability: '0.5', cooldown: '10' });
    expect(draft.autoReply.probability).toBeCloseTo(0.005);
    expect(draft.autoReply.cooldownSeconds).toBe(10);
    expect(() => applied(form('auto_reply-rate'), { probability: '1', cooldown: '1.5' })).toThrow(
      SettingsInputError,
    );
  });
  it('rejects a field submitted with another component type', () => {
    const target = form('channels');
    const types = expectedFieldTypes(
      target.fields(target.read(panelContext().committed, panelContext()), panelContext()),
    );
    expect(() =>
      readSubmission(
        submission({ debug: { type: ComponentType.RoleSelect, values: [PANEL_IDS.role] } }),
        types,
      ),
    ).toThrow(GuildSettingsError);
  });
  it('treats an omitted optional field as empty', () => {
    const target = form('channels');
    const ctx = panelContext();
    const values = readSubmission(
      submission({}),
      expectedFieldTypes(target.fields(target.read(ctx.committed, ctx), ctx)),
    );
    expect(values).toEqual({ debug: [], event: [], giveaway: [] });
  });
  it('rejects unknown choices and duplicate selections', () => {
    expect(() =>
      applied(form('auto_reply-behaviors'), { behaviors: ['keywords', 'bogus'] }),
    ).toThrow(GuildSettingsError);
    expect(() => applied(form('social-providers'), { providers: ['twitter', 'twitter'] })).toThrow(
      GuildSettingsError,
    );
    expect(() => applied(form('general'), { language: 'fr', time_zone: '' })).toThrow(
      GuildSettingsError,
    );
  });
});

describe('settings form semantics', () => {
  it('applies a simple feature switch, scope mode and channels in one form', () => {
    const draft = applied(form('scope-roll_call'), {
      enabled: 'off',
      mode: 'allowlist',
      allowed: [PANEL_IDS.channel],
      excluded: [PANEL_IDS.otherChannel],
    });
    expect(draft.features.roll_call).toEqual({
      enabled: false,
      mode: 'allowlist',
      channelIds: [PANEL_IDS.channel],
      excludedChannelIds: [PANEL_IDS.otherChannel],
    });
  });
  it('keeps channels hidden from a delegated editor', () => {
    const settings = defaultGuildSettings(fullCapabilities);
    settings.access = { mode: 'everyone', roleIds: [], categories: ['auto_reply'] };
    settings.features.auto_reply.excludedChannelIds = [PANEL_IDS.hiddenChannel, PANEL_IDS.channel];
    const ctx = panelContext({ settings, actor: { ...managerActor, manager: false } });
    const draft = applied(
      form('scope-auto_reply'),
      { enabled: 'on', mode: 'all', allowed: [], excluded: [PANEL_IDS.otherChannel] },
      ctx,
    );
    expect(draft.features.auto_reply.excludedChannelIds).toEqual([
      PANEL_IDS.hiddenChannel,
      PANEL_IDS.otherChannel,
    ]);
    const manager = applied(
      form('scope-auto_reply'),
      { enabled: 'on', mode: 'all', allowed: [], excluded: [] },
      panelContext({ settings }),
    );
    expect(manager.features.auto_reply.excludedChannelIds).toEqual([]);
  });
  it('puts a feature output destination beside its switch', () => {
    const ctx = panelContext();
    const fields = form('scope-guild_events').fields(
      form('scope-guild_events').read(ctx.committed, ctx),
      ctx,
    );
    expect(fields).toHaveLength(5);
    const destination = fields[1]!.toJSON().component;
    expect(destination).toMatchObject({
      custom_id: 'destination',
      channel_types: [ChannelType.GuildText, ChannelType.GuildAnnouncement],
    });
    const draft = applied(form('scope-guild_events'), {
      enabled: 'on',
      mode: 'all',
      allowed: [],
      excluded: [],
      destination: [PANEL_IDS.channel],
    });
    expect(draft.channels.event).toBe(PANEL_IDS.channel);
  });
  it('lets scope selectors pick forum, media and voice channels but not destinations', () => {
    const ctx = panelContext();
    const scope = form('scope-auto_reply').fields(
      form('scope-auto_reply').read(ctx.committed, ctx),
      ctx,
    );
    const types = scope.flatMap((label) => {
      const component = label.toJSON().component;
      return 'channel_types' in component ? [component.channel_types] : [];
    });
    expect(types).toHaveLength(2);
    for (const value of types)
      expect(value).toEqual(
        expect.arrayContaining([
          ChannelType.GuildForum,
          ChannelType.GuildMedia,
          ChannelType.GuildVoice,
        ]),
      );
  });
  it('keeps manager-only social controls out of delegated forms', () => {
    const settings = defaultGuildSettings(fullCapabilities);
    settings.access = { mode: 'everyone', roleIds: [], categories: ['social_preview'] };
    const ctx = panelContext({ settings, actor: { ...managerActor, manager: false } });
    const ids = form('social-display')
      .fields(form('social-display').read(settings, ctx), ctx)
      .map((label) => label.toJSON().component.custom_id);
    expect(ids).toEqual(['video', 'strategy']);
    expect(
      JSON.stringify(
        form('social-display').fields(form('social-display').read(settings, ctx), ctx),
      ),
    ).not.toContain('delete');
    settings.socialPreview.originalMessageStrategy = 'delete';
    const locked = panelContext({ settings, actor: { ...managerActor, manager: false } });
    const draft = applied(form('social-display'), { video: 'off' }, locked);
    expect(draft.socialPreview.originalMessageStrategy).toBe('delete');
    expect(draft.socialPreview.videoEnabled).toBe(false);
  });
  it('caps preview counts at both five and the deployment limit', () => {
    const ctx = panelContext({ capabilities: { ...fullCapabilities, maxPreviewUrls: 3 } });
    expect(() =>
      applied(form('social-display'), { video: 'on', strategy: 'leave', max_urls: '4' }, ctx),
    ).toThrow(SettingsInputError);
    expect(
      applied(form('social-display'), { video: 'on', strategy: 'leave', max_urls: '3' }, ctx)
        .socialPreview.maxUrlsPerMessage,
    ).toBe(3);
  });
  it('switches entertainment commands and cooldowns separately', () => {
    const commands = applied(form('entertainment-commands'), {
      commands: ['gay', 'give_score', 'menu_get_avatar'],
    });
    expect(commands.entertainment.random_restaurant.enabled).toBe(false);
    expect(commands.entertainment.gay.enabled).toBe(true);
    const slash = applied(form('entertainment-slash'), {
      gay: '30',
      give_score: '0',
      random_restaurant: '0',
    });
    expect(slash.entertainment.gay.cooldownSeconds).toBe(30);
    expect(slash.entertainment.menu_get_avatar.cooldownSeconds).toBe(0);
    expect(() =>
      applied(form('entertainment-menu'), {
        menu_author_avatar: '86401',
        menu_get_avatar: '0',
        menu_get_sticker: '0',
        menu_give_score: '0',
      }),
    ).toThrow(SettingsInputError);
  });
  it.each([
    ['moderation', 'moderationVote'],
    ['thread_vote', 'threadVote'],
  ] as const)('splits %s vote parameters into threshold, timing and roles', (prefix, section) => {
    const threshold = applied(form(`${prefix}-threshold`), {
      threshold_mode: 'dynamic',
      threshold: '3',
      ratio: '40',
    });
    expect(threshold[section]).toMatchObject({
      thresholdMode: 'dynamic',
      threshold: 3,
      activeRatioPercent: 40,
    });
    expect(() =>
      applied(form(`${prefix}-threshold`), {
        threshold_mode: 'fixed',
        threshold: '1',
        ratio: '40',
      }),
    ).toThrow(SettingsInputError);
    const timing =
      prefix === 'moderation'
        ? applied(form('moderation-timing'), { window: '120', duration: '5' })
        : applied(form('thread_vote-timing'), { window: '30', ban_duration: '168' });
    expect(changedSettingsPaths(panelContext().committed, timing)).toHaveLength(2);
    const roles = applied(form(`${prefix}-roles`), { voter_roles: [PANEL_IDS.role] });
    expect(roles[section].voterRoleIds).toEqual([PANEL_IDS.role]);
  });
  it('edits announcement publisher roles in their own manager-only form', () => {
    const target = form('announcements-roles');
    const draft = applied(target, { publisher_roles: [PANEL_IDS.role] });
    expect(draft.announcements.publisherRoleIds).toEqual([PANEL_IDS.role]);
    expect(target.roles).toEqual([{ field: 'publisher_roles', editor: false }]);
    expect(target.summary(draft, panelContext())).toContain('summary.publishers');
    expect(applied(target, { publisher_roles: [] }).announcements.publisherRoleIds).toEqual([]);
    expect(target.summary(panelContext().committed, panelContext())).toBe(
      'summary.publishers_managers',
    );
    const committed = defaultGuildSettings(fullCapabilities);
    committed.access = { mode: 'everyone', roleIds: [], categories: [...CATEGORIES] };
    const delegated = panelContext({
      actor: { ...managerActor, manager: false },
      settings: committed,
    });
    expect(target.available(delegated)).toBe(false);
    expect(form('scope-announcements').available(delegated)).toBe(false);
  });
  it('edits thread claim reviewers as members and roles in one manager-only form', () => {
    const target = form('thread_management-reviewers');
    const ctx = panelContext();
    const modal = buildFormModal(panelSession(), target, 'n', target.read(ctx.committed, ctx), ctx);
    expect(
      modal.toJSON().components.map((label) => ('component' in label ? label.component.type : 0)),
    ).toEqual([ComponentType.UserSelect, ComponentType.RoleSelect]);
    const draft = applied(target, {
      reviewer_users: [PANEL_IDS.member],
      reviewer_roles: [PANEL_IDS.role],
    });
    expect(draft.threadManagement).toEqual({
      claimReviewerUserIds: [PANEL_IDS.member],
      claimReviewerRoleIds: [PANEL_IDS.role],
    });
    expect(target.roles).toEqual([{ field: 'reviewer_roles', editor: false }]);
    expect(target.users).toEqual(['reviewer_users']);
    expect(target.summary(ctx.committed, ctx)).toBe('summary.claim_reviewers_managers');
    expect(
      applied(target, { reviewer_users: [], reviewer_roles: [] }, panelContext({ settings: draft }))
        .threadManagement,
    ).toEqual({ claimReviewerUserIds: [], claimReviewerRoleIds: [] });
    // Members who left are not offered as selector defaults.
    const gone = cloneSettings(draft);
    gone.threadManagement.claimReviewerUserIds = ['888888888888888888'];
    const json = JSON.stringify(
      buildFormModal(panelSession(gone), target, 'n', target.read(gone, ctx), ctx).toJSON(),
    );
    expect(json).not.toContain('888888888888888888');
    const committed = defaultGuildSettings(fullCapabilities);
    committed.access = { mode: 'everyone', roleIds: [], categories: [...CATEGORIES] };
    const delegated = panelContext({
      actor: { ...managerActor, manager: false },
      settings: committed,
    });
    expect(target.available(delegated)).toBe(false);
  });
  it('requires an earthquake channel while a feed is on and allows no role', () => {
    expect(() =>
      applied(form('earthquake-delivery'), { alerts: 'on', reports: 'off', channel: [] }),
    ).toThrow(SettingsInputError);
    const draft = applied(form('earthquake-delivery'), {
      alerts: 'on',
      reports: 'off',
      channel: [PANEL_IDS.channel],
    });
    expect(draft.earthquake).toMatchObject({ alertsEnabled: true, channelId: PANEL_IDS.channel });
    expect(applied(form('earthquake-role'), { role: [] }).earthquake.roleId).toBeNull();
  });
  it('offers only switching off an earthquake source the operator has not configured', () => {
    const settings = defaultGuildSettings(fullCapabilities);
    const unavailable = panelContext({
      settings,
      capabilities: { ...fullCapabilities, earthquake: { alerts: false, reports: true } },
    });
    const target = form('earthquake-delivery');
    expect(
      target
        .fields(target.read(settings, unavailable), unavailable)
        .map((label) => label.toJSON().component.custom_id),
    ).toEqual(['reports', 'channel']);
    settings.earthquake = {
      alertsEnabled: true,
      reportsEnabled: false,
      channelId: PANEL_IDS.channel,
      roleId: null,
    };
    const stale = panelContext({ settings, capabilities: unavailable.capabilities });
    expect(
      applied(target, { alerts: 'off', reports: 'off', channel: [PANEL_IDS.channel] }, stale)
        .earthquake.alertsEnabled,
    ).toBe(false);
  });
  it('requires editor roles for role-based access and orders grants', () => {
    expect(() => applied(form('access'), { audience: 'roles', roles: [], grants: [] })).toThrow(
      SettingsInputError,
    );
    const draft = applied(form('access'), {
      audience: 'roles',
      roles: [PANEL_IDS.role],
      grants: ['reports', 'auto_reply'],
    });
    expect(draft.access).toEqual({
      mode: 'roles',
      roleIds: [PANEL_IDS.role],
      categories: ['auto_reply', 'reports'],
    });
  });
  it('validates time zones and turns a blank one into inheritance', () => {
    expect(() => applied(form('general'), { language: 'en', time_zone: 'Mars/Base' })).toThrow(
      SettingsInputError,
    );
    expect(() => applied(form('general'), { language: 'en', time_zone: '+08:00' })).toThrow(
      SettingsInputError,
    );
    const draft = applied(form('general'), { language: 'zh-TW', time_zone: ' Asia/Taipei ' });
    expect(draft.general).toEqual({ language: 'zh-TW', timeZone: 'Asia/Taipei' });
    expect(
      applied(form('general'), { language: 'inherit', time_zone: '' }).general.timeZone,
    ).toBeNull();
  });
  it('limits output destinations to one channel each', () => {
    expect(() =>
      applied(form('channels'), {
        debug: [PANEL_IDS.channel, PANEL_IDS.otherChannel],
        event: [],
        giveaway: [],
      }),
    ).toThrow(GuildSettingsError);
  });
});
