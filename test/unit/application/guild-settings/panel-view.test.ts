import { describe, expect, it } from 'vitest';
import { ButtonStyle, ComponentType } from 'discord.js';
import { FEATURES, cloneSettings, type GuildSettings } from '../../../../src/core/guild-settings';
import {
  PANEL_ENTRIES,
  PANEL_TABS,
  attentionItems,
  entryState,
  entryVisible,
  visibleTabs,
} from '../../../../src/application/guild-settings/panel-registry';
import {
  decodeView,
  encodeView,
  renderPanel,
} from '../../../../src/application/guild-settings/panel-view';
import { countV2Components, v2TextLength } from '../../../../src/infra/discord/v2';
import {
  PANEL_IDS,
  buttonsOf,
  fullCapabilities,
  fullSettings,
  managerActor,
  panelContext,
  panelSession,
  textOf,
} from '../../../fixtures/settings-panel';

const settings = (): GuildSettings => fullSettings();
const delegated = { ...managerActor, manager: false };
const delegatedSettings = (): GuildSettings => {
  const value = settings();
  value.access = {
    mode: 'everyone',
    roleIds: [],
    categories: ['auto_reply', 'social_preview', 'activities', 'giveaways', 'temp_roles'],
  };
  return value;
};
/** Every condition that makes an entry unable to work, at once. */
const broken = (): GuildSettings => {
  const value = settings();
  for (const feature of FEATURES) value.features[feature].enabled = true;
  value.channels = { debug: null, event: '888888888888888881', giveaway: '888888888888888882' };
  value.autoReply = {
    ...value.autoReply,
    keywords: false,
    random: false,
    dice: false,
    reactions: false,
  };
  value.socialPreview.providers = [];
  value.moderationVote.voterRoleIds = ['888888888888888883'];
  value.threadVote.voterRoleIds = ['888888888888888884'];
  value.announcements.publisherRoleIds = ['888888888888888887'];
  value.earthquake = {
    alertsEnabled: true,
    reportsEnabled: false,
    channelId: '888888888888888885',
    roleId: null,
  };
  value.access = { mode: 'roles', roleIds: ['888888888888888886'], categories: [] };
  return value;
};
const withinLimits = (components: readonly unknown[]): void => {
  expect(countV2Components(components as never)).toBeLessThanOrEqual(40);
  expect(v2TextLength(components as never)).toBeLessThanOrEqual(4000);
  for (const button of buttonsOf(components)) {
    expect(button.custom_id?.length ?? 0).toBeLessThanOrEqual(100);
    expect(button.label?.length ?? 0).toBeLessThanOrEqual(80);
  }
  const ids = buttonsOf(components).map((button) => button.custom_id);
  expect(new Set(ids).size).toBe(ids.length);
};

describe('settings panel tabs', () => {
  it('groups at most six entries per tab and puts every feature in a tab', () => {
    for (const tab of PANEL_TABS)
      expect(PANEL_ENTRIES.filter((entry) => entry.tab === tab).length).toBeLessThanOrEqual(6);
    for (const feature of FEATURES)
      expect(PANEL_ENTRIES.some((entry) => entry.feature === feature)).toBe(true);
  });
  it.each(PANEL_TABS)('renders the %s tab within Discord limits', (tab) => {
    const ctx = panelContext();
    const components = renderPanel(panelSession(), ctx, { kind: 'tab', tab });
    withinLimits(components);
    const text = textOf(components);
    for (const entry of PANEL_ENTRIES.filter((value) => value.tab === tab))
      expect(text).toContain(entry.label);
    const tabs = buttonsOf(components).filter((button) => button.custom_id?.includes('|tab|'));
    expect(tabs.map((button) => button.label)).toEqual(PANEL_TABS.map((value) => `tab.${value}`));
    expect(tabs.find((button) => button.custom_id?.endsWith(`|${tab}`))?.style).toBe(
      ButtonStyle.Primary,
    );
  });
  it('marks state and offers in-place enabling for simple features only', () => {
    const value = settings();
    value.features.roll_call.enabled = false;
    value.features.talk.enabled = true;
    value.features.auto_reply.enabled = false;
    const chat = renderPanel(panelSession(), panelContext({ settings: value }), {
      kind: 'tab',
      tab: 'chat',
    });
    const text = textOf(chat);
    expect(text).toContain('🟢 **feature.talk**');
    expect(text).toContain('⚪ **feature.auto_reply**');
    const buttons = buttonsOf(chat);
    expect(buttons.find((button) => button.custom_id?.endsWith('|open|auto_reply'))?.label).toBe(
      'button.settings',
    );
    const activities = buttonsOf(
      renderPanel(panelSession(), panelContext({ settings: value }), {
        kind: 'tab',
        tab: 'activities',
      }),
    );
    expect(activities.find((button) => button.custom_id?.endsWith('|on|roll_call'))).toMatchObject({
      label: 'button.enable',
      style: ButtonStyle.Success,
    });
  });
  it('does not offer in-place enabling while a required destination is missing', () => {
    const value = settings();
    value.features.guild_events.enabled = false;
    value.channels.event = null;
    const buttons = buttonsOf(
      renderPanel(panelSession(), panelContext({ settings: value }), {
        kind: 'tab',
        tab: 'moderation',
      }),
    );
    expect(buttons.some((button) => button.custom_id?.endsWith('|on|guild_events'))).toBe(false);
    expect(buttons.some((button) => button.custom_id?.endsWith('|open|guild_events'))).toBe(true);
  });
  it('lists entries that cannot work above the tabs, with a direct fix', () => {
    const value = settings();
    value.features.guild_events.enabled = true;
    value.channels.event = null;
    const components = renderPanel(panelSession(), panelContext({ settings: value }), {
      kind: 'tab',
      tab: 'chat',
    });
    expect(components).toHaveLength(2);
    const attention = components[0]!.toJSON() as { accent_color?: number };
    expect(attention.accent_color).toBe(0xfee75c);
    expect(textOf([components[0]])).toContain('attention.missing_destination');
    expect(buttonsOf([components[0]])[0]).toMatchObject({
      custom_id: 'settings|opaque_session|fix|guild_events',
      style: ButtonStyle.Primary,
    });
  });
  it('degrades attention items to an overflow line under the component limit', () => {
    const ctx = panelContext({ settings: broken() });
    expect(attentionItems(ctx.committed, ctx).length).toBeGreaterThanOrEqual(9);
    for (const tab of PANEL_TABS) {
      const components = renderPanel(
        panelSession(),
        ctx,
        { kind: 'tab', tab },
        {
          tone: 'success',
          text: 'x'.repeat(1500),
          action: { action: 'undo', detail: 't', label: 'u' },
        },
      );
      withinLimits(components);
      expect(textOf(components)).toContain('attention.more');
    }
  });
  it('flags announcements only when every publisher role was deleted', () => {
    const value = settings();
    value.announcements.publisherRoleIds = ['888888888888888887'];
    const reasons = (ctx: ReturnType<typeof panelContext>) =>
      attentionItems(ctx.committed, ctx).map((item) => `${item.entry.id}:${item.reason}`);
    expect(reasons(panelContext({ settings: value }))).toContain(
      'announcements:attention.publisher_roles_missing',
    );
    value.announcements.publisherRoleIds.push(PANEL_IDS.role);
    expect(reasons(panelContext({ settings: value }))).not.toContain(
      'announcements:attention.publisher_roles_missing',
    );
    value.announcements.publisherRoleIds = [];
    expect(
      reasons(panelContext({ settings: value })).filter((reason) =>
        reason.startsWith('announcements:'),
      ),
    ).toEqual([]);
  });
  it('flags thread management only when every configured claim reviewer is gone', () => {
    const value = settings();
    const reasons = (ctx: ReturnType<typeof panelContext>) =>
      attentionItems(ctx.committed, ctx)
        .filter((item) => item.entry.id === 'thread_management')
        .map((item) => item.reason);
    // An empty list falls back to the server's managers.
    expect(reasons(panelContext({ settings: value }))).toEqual([]);
    value.threadManagement.claimReviewerUserIds = ['888888888888888888'];
    value.threadManagement.claimReviewerRoleIds = ['888888888888888889'];
    expect(reasons(panelContext({ settings: value }))).toEqual([
      'attention.claim_reviewers_missing',
    ]);
    value.threadManagement.claimReviewerUserIds.push(PANEL_IDS.member);
    expect(reasons(panelContext({ settings: value }))).toEqual([]);
    value.threadManagement.claimReviewerUserIds = [];
    value.threadManagement.claimReviewerRoleIds = [PANEL_IDS.role];
    expect(reasons(panelContext({ settings: value }))).toEqual([]);
    value.threadManagement.claimReviewerRoleIds = ['888888888888888889'];
    value.features.thread_management.enabled = false;
    expect(reasons(panelContext({ settings: value }))).toEqual([]);
  });
  it('sends the claim reviewer fix straight to the reviewer form', () => {
    const value = settings();
    value.threadManagement.claimReviewerUserIds = ['888888888888888888'];
    const tabs = renderPanel(panelSession(value), panelContext({ settings: value }), {
      kind: 'tab',
      tab: 'moderation',
    });
    const fixes = buttonsOf(tabs)
      .map((button) => button.custom_id ?? '')
      .filter((id) => id.includes('|edit|') || id.includes('|fix|'));
    expect(fixes).toContain('settings|opaque_session|edit|thread_management-reviewers');
    expect(fixes).not.toContain('settings|opaque_session|fix|thread_management');
  });
  it('shows claim reviewers in the thread management summary', () => {
    const value = settings();
    value.threadManagement.claimReviewerUserIds = [PANEL_IDS.member];
    value.threadManagement.claimReviewerRoleIds = [PANEL_IDS.role];
    const text = textOf(
      renderPanel(panelSession(value), panelContext({ settings: value }), {
        kind: 'tab',
        tab: 'moderation',
      }),
    );
    expect(text).toContain(
      `summary.claim_reviewers${JSON.stringify({ reviewers: `<@${PANEL_IDS.member}>summary.list_separator<@&${PANEL_IDS.role}>` })}`,
    );
  });
  it('bounds long channel lists in summaries', () => {
    const value = settings();
    const many = Array.from({ length: 25 }, (_, index) => `9${String(index).padStart(17, '0')}`);
    for (const feature of FEATURES) {
      value.features[feature].mode = 'allowlist';
      value.features[feature].channelIds = many;
      value.features[feature].excludedChannelIds = many;
    }
    const ctx = panelContext({ settings: value, visibleChannelIds: new Set(many) });
    for (const tab of PANEL_TABS)
      withinLimits(renderPanel(panelSession(), ctx, { kind: 'tab', tab }));
  });
  it('hides features the deployment does not offer and the earthquake entry without sources', () => {
    const { earthquake: _earthquake, ...rest } = fullCapabilities;
    const ctx = panelContext({
      capabilities: { ...rest, features: { ...fullCapabilities.features, talk: false } },
    });
    expect(
      PANEL_ENTRIES.filter((entry) => entryVisible(entry, ctx)).map((entry) => entry.id),
    ).not.toEqual(expect.arrayContaining(['talk']));
    const server = textOf(renderPanel(panelSession(), ctx, { kind: 'tab', tab: 'server' }));
    expect(server).not.toContain('entry.earthquake');
    expect(textOf(renderPanel(panelSession(), ctx, { kind: 'tab', tab: 'chat' }))).not.toContain(
      'feature.talk',
    );
  });
  it('shows delegated editors only what they may change', () => {
    const ctx = panelContext({ actor: delegated, settings: delegatedSettings() });
    expect(visibleTabs(ctx)).toEqual(['chat', 'activities', 'server']);
    const server = textOf(renderPanel(panelSession(), ctx, { kind: 'tab', tab: 'server' }));
    expect(server).toContain('entry.history');
    expect(server).not.toContain('entry.access');
    const moderation = renderPanel(panelSession(), ctx, { kind: 'tab', tab: 'moderation' });
    expect(textOf(moderation)).not.toContain('feature.moderation_vote');
    const announcements = PANEL_ENTRIES.find((entry) => entry.id === 'announcements')!;
    expect(entryVisible(announcements, ctx)).toBe(false);
  });
});

describe('settings feature pages', () => {
  const pages = PANEL_ENTRIES.filter((entry) => entry.forms.length > 1);
  it.each(pages.map((entry) => entry.id))('renders the %s page within limits', (id) => {
    const components = renderPanel(panelSession(), panelContext(), { kind: 'page', entry: id });
    withinLimits(components);
    const buttons = buttonsOf(components);
    expect(buttons.filter((button) => button.custom_id?.includes('|edit|')).length).toBe(
      PANEL_ENTRIES.find((entry) => entry.id === id)!.forms.length,
    );
    expect(buttons.at(-1)?.custom_id).toMatch(/\|back\|/);
  });
  it('marks the group that was just edited', () => {
    const components = renderPanel(panelSession(), panelContext(), {
      kind: 'page',
      entry: 'auto_reply',
      edited: 'auto_reply-rate',
    });
    expect(textOf(components)).toMatch(/group\.rate\*\* just_edited/);
  });
  it('shows only the groups a delegated editor may change', () => {
    const value = delegatedSettings();
    value.socialPreview.originalMessageStrategy = 'leave';
    const components = renderPanel(
      panelSession(),
      panelContext({ actor: delegated, settings: value }),
      { kind: 'page', entry: 'social_preview' },
    );
    expect(
      buttonsOf(components).filter((button) => button.custom_id?.includes('|edit|')),
    ).toHaveLength(3);
  });
  it('falls back to the tab for hidden or single-form entries', () => {
    const ctx = panelContext({ actor: delegated, settings: delegatedSettings() });
    const hidden = renderPanel(panelSession(), ctx, { kind: 'page', entry: 'moderation_vote' });
    expect(textOf(hidden)).toContain('## title');
    const simple = renderPanel(panelSession(), panelContext(), { kind: 'page', entry: 'talk' });
    expect(textOf(simple)).toContain('## title');
  });
});

describe('settings history view', () => {
  const audit = Array.from({ length: 20 }, (_, index) => ({
    operationId: `op${index}`,
    revision: index + 1,
    userId: PANEL_IDS.user,
    at: 1_700_000_000_000 + index * 1000,
    paths: index % 2 ? ['moderationVote.threshold'] : ['autoReply.probability'],
  }));
  it('pages recent revisions in place, newest first', () => {
    const first = renderPanel(
      panelSession(),
      panelContext(),
      { kind: 'history', page: 0 },
      undefined,
      audit,
    );
    withinLimits(first);
    expect(textOf(first)).toContain('"revision":20');
    const ids = buttonsOf(first).map((button) => button.custom_id);
    expect(ids).toContain('settings|opaque_session|history|1');
    const last = renderPanel(
      panelSession(),
      panelContext(),
      { kind: 'history', page: 9 },
      undefined,
      audit,
    );
    expect(textOf(last)).toContain('"revision":1');
  });
  it('omits changes the editor may not see', () => {
    const ctx = panelContext({ actor: delegated, settings: delegatedSettings() });
    const text = textOf(
      renderPanel(panelSession(), ctx, { kind: 'history', page: 0 }, undefined, audit),
    );
    expect(text).not.toContain('moderationVote');
    expect(text).not.toContain('parameter.threshold');
    expect(text).toContain('parameter.probability');
  });
  it('states an empty history', () => {
    expect(
      textOf(renderPanel(panelSession(), panelContext(), { kind: 'history', page: 0 })),
    ).toContain('empty_history');
  });
});

describe('settings view state', () => {
  it('round-trips views and rejects unknown ones', () => {
    expect(decodeView(encodeView({ kind: 'tab', tab: 'server' }))).toEqual({
      kind: 'tab',
      tab: 'server',
    });
    expect(decodeView(encodeView({ kind: 'page', entry: 'auto_reply' }))).toEqual({
      kind: 'page',
      entry: 'auto_reply',
    });
    expect(decodeView('history:2')).toEqual({ kind: 'history', page: 2 });
    expect(decodeView('page:nope')).toBeUndefined();
    expect(decodeView('tab:nope')).toBeUndefined();
    expect(decodeView(undefined)).toBeUndefined();
  });
  it('renders a notice with its action above the panel', () => {
    const components = renderPanel(
      panelSession(),
      panelContext(),
      { kind: 'tab', tab: 'chat' },
      {
        tone: 'error',
        text: 'bad',
        action: { action: 'retry', detail: 'auto_reply-rate', label: 'again' },
      },
    );
    expect(components[0]!.toJSON()).toMatchObject({
      accent_color: 0xed4245,
      components: [
        {
          type: ComponentType.Section,
          accessory: {
            custom_id: 'settings|opaque_session|retry|auto_reply-rate',
            style: ButtonStyle.Primary,
          },
        },
      ],
    });
  });
  it('flags an enabled rotation the bot cannot apply without Manage Server', () => {
    const value = settings();
    value.profileRotation.enabled = true;
    const entry = PANEL_ENTRIES.find((candidate) => candidate.id === 'profile_rotation')!;
    expect(entryState(entry, value, panelContext({ settings: value }))).toBe('on');
    const blocked = panelContext({ settings: value, botCanManageGuild: false });
    expect(entryState(entry, value, blocked)).toBe('attention');
    value.profileRotation.enabled = false;
    expect(entryState(entry, value, blocked)).toBe('off');
  });
  it('keeps every entry reachable on a full deployment', () => {
    const ctx = panelContext({ settings: cloneSettings(settings()) });
    for (const entry of PANEL_ENTRIES) expect(entryVisible(entry, ctx)).toBe(true);
  });
});
