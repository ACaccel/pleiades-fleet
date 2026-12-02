import { beforeAll, describe, expect, it } from 'vitest';
import { FEATURES, defaultGuildSettings, type GuildSettings } from '../../src/core/guild-settings';
import { I18NextTranslator } from '../../src/core/i18n/i18next-translator';
import { settingsForm } from '../../src/application/guild-settings/panel-forms';
import { PANEL_ENTRIES, PANEL_TABS } from '../../src/application/guild-settings/panel-registry';
import { buildFormModal, renderPanel } from '../../src/application/guild-settings/panel-view';
import enCommands from '../../src/i18n/locales/en/commands.json';
import enReplies from '../../src/i18n/locales/en/replies.json';
import enErrors from '../../src/i18n/locales/en/errors.json';
import zhCommands from '../../src/i18n/locales/zh-TW/commands.json';
import zhReplies from '../../src/i18n/locales/zh-TW/replies.json';
import zhErrors from '../../src/i18n/locales/zh-TW/errors.json';
import {
  PANEL_IDS,
  buttonsOf,
  fullCapabilities,
  panelContext,
  panelSession,
  textOf,
} from '../fixtures/settings-panel';

let translator: I18NextTranslator;
beforeAll(async () => {
  translator = await I18NextTranslator.create({
    en: { commands: enCommands, replies: enReplies, errors: enErrors },
    'zh-TW': { commands: zhCommands, replies: zhReplies, errors: zhErrors },
  });
});

/** Settings that exercise every summary and attention string. */
const variants = (): GuildSettings[] => {
  const plain = defaultGuildSettings(fullCapabilities);
  const varied = defaultGuildSettings(fullCapabilities);
  for (const feature of FEATURES) varied.features[feature].enabled = true;
  varied.features.talk = {
    enabled: true,
    mode: 'allowlist',
    channelIds: [PANEL_IDS.channel],
    excludedChannelIds: [PANEL_IDS.otherChannel],
  };
  varied.features.roll_call = {
    enabled: true,
    mode: 'allowlist',
    channelIds: [],
    excludedChannelIds: [],
  };
  varied.features.reports = {
    enabled: true,
    mode: 'allowlist',
    channelIds: [PANEL_IDS.channel],
    excludedChannelIds: [],
  };
  varied.features.role_panels = {
    enabled: true,
    mode: 'all',
    channelIds: [],
    excludedChannelIds: [PANEL_IDS.channel],
  };
  varied.channels = { debug: null, event: '888888888888888881', giveaway: '888888888888888882' };
  varied.autoReply = {
    ...varied.autoReply,
    keywords: false,
    random: false,
    dice: false,
    reactions: false,
  };
  varied.socialPreview = { ...varied.socialPreview, providers: [], videoEnabled: false };
  varied.entertainment.gay = { enabled: false, cooldownSeconds: 30 };
  varied.entertainment.menu_get_avatar = { enabled: true, cooldownSeconds: 5 };
  varied.moderationVote = {
    ...varied.moderationVote,
    thresholdMode: 'dynamic',
    voterRoleIds: ['888888888888888883'],
  };
  varied.threadVote = {
    ...varied.threadVote,
    thresholdMode: 'fixed',
    voterRoleIds: [PANEL_IDS.role],
  };
  varied.announcements.publisherRoleIds = ['888888888888888887'];
  varied.earthquake = {
    alertsEnabled: true,
    reportsEnabled: false,
    channelId: '888888888888888885',
    roleId: PANEL_IDS.role,
  };
  varied.access = { mode: 'roles', roleIds: ['888888888888888886'], categories: ['auto_reply'] };
  varied.general = { language: 'en', timeZone: 'Asia/Taipei' };
  const everyone = defaultGuildSettings(fullCapabilities);
  everyone.access = { mode: 'everyone', roleIds: [], categories: ['auto_reply', 'reports'] };
  return [plain, varied, everyone];
};

describe.each(['en', 'zh-TW'] as const)('settings panel in %s', (locale) => {
  const t = (key: string, params?: Record<string, string | number>): string =>
    translator.tStrict(`replies:settings.${key}`, params, locale);
  const notices = () => [
    {
      tone: 'success' as const,
      text: t('notice.saved', { label: 'x' }),
      action: { action: 'undo', detail: 'a', label: t('button.undo') },
    },
    {
      tone: 'error' as const,
      text: t('notice.not_saved', {
        reason: t('notice.invalid_input', { field: 'a', hint: 'b', value: 'c' }),
      }),
      action: { action: 'retry', detail: 'general', label: t('button.retry') },
    },
    {
      tone: 'info' as const,
      text: [
        t('notice.unchanged', { label: 'x' }),
        t('notice.undone', { label: 'x' }),
        t('notice.undo_expired'),
        t('notice.undo_conflict'),
        t('notice.entry_unavailable'),
      ].join('\n'),
    },
  ];

  it.each(PANEL_TABS)('resolves every %s tab string within Discord limits', (tab) => {
    for (const settings of variants())
      for (const notice of notices()) {
        const components = renderPanel(
          panelSession(settings),
          panelContext({ settings, t }),
          { kind: 'tab', tab },
          notice,
        );
        const text = textOf(components);
        expect(text).not.toContain('replies:settings.');
        expect(text).not.toContain('Tomori');
        for (const button of buttonsOf(components))
          expect(button.label!.length).toBeLessThanOrEqual(80);
      }
  });
  it.each(PANEL_ENTRIES.filter((entry) => entry.forms.length > 1).map((entry) => entry.id))(
    'resolves every %s page string',
    (entry) => {
      for (const settings of variants()) {
        const components = renderPanel(panelSession(settings), panelContext({ settings, t }), {
          kind: 'page',
          entry,
          edited: PANEL_ENTRIES.find((value) => value.id === entry)!.forms[1]!,
        });
        expect(textOf(components)).not.toContain('replies:settings.');
      }
    },
  );
  it('resolves the history view', () => {
    const text = textOf(
      renderPanel(panelSession(), panelContext({ t }), { kind: 'history', page: 0 }, undefined, [
        {
          operationId: 'o',
          revision: 4,
          userId: PANEL_IDS.user,
          at: 0,
          paths: ['autoReply.dice', 'features.talk.mode'],
        },
      ]),
    );
    expect(text).not.toContain('replies:settings.');
    expect(text).toContain('<t:0:R>');
  });
  it.each(PANEL_ENTRIES.flatMap((entry) => entry.forms))(
    'resolves the %s modal within field limits',
    (id) => {
      const form = settingsForm(id)!;
      for (const manager of [true, false]) {
        const settings = defaultGuildSettings(fullCapabilities);
        const ctx = panelContext({ settings, t, actor: { ...panelContext().actor, manager } });
        const modal = buildFormModal(
          panelSession(),
          form,
          'nonce',
          form.read(settings, ctx),
          ctx,
        ).toJSON();
        expect(modal.title.length).toBeLessThanOrEqual(45);
        expect(JSON.stringify(modal)).not.toContain('replies:settings.');
        for (const label of modal.components) {
          if (!('label' in label)) continue;
          expect(label.label.length).toBeLessThanOrEqual(45);
          expect(label.description?.length ?? 0).toBeLessThanOrEqual(100);
          const component = label.component as { options?: { label: string }[] };
          for (const option of component.options ?? [])
            expect(option.label.length).toBeLessThanOrEqual(100);
        }
        expect(form.summary(settings, ctx)).not.toContain('replies:settings.');
      }
    },
  );
  it('includes command help, the jump option and every user error', () => {
    for (const key of [
      'forbidden',
      'expired',
      'invalid',
      'conflict',
      'unavailable',
      'pending',
      'guild_only',
      'failed',
    ])
      expect(translator.tStrict(`errors:settings.${key}`, undefined, locale)).toBeTruthy();
    expect(translator.tStrict('commands:settings.description', undefined, locale)).not.toContain(
      'Tomori',
    );
    expect(
      translator.tStrict('commands:settings.options.feature.description', undefined, locale),
    ).toBeTruthy();
    expect(translator.tStrict('replies:help.details.settings', undefined, locale)).toBeTruthy();
    for (const entry of PANEL_ENTRIES) {
      expect(t(entry.label)).toBeTruthy();
      expect(`${t(`tab.${entry.tab}`)} › ${t(entry.label)}`.length).toBeLessThanOrEqual(100);
    }
  });
});
