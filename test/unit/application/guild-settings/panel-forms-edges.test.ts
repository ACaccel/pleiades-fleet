import { describe, expect, it } from 'vitest';
import { ComponentType } from 'discord.js';
import {
  GuildSettingsError,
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
  referencedImages,
  settingsForm,
  type SettingsForm,
} from '../../../../src/application/guild-settings/panel-forms';
import type { SettingsFormValues } from '../../../../src/application/guild-settings/session';
import {
  PANEL_IDS,
  fullCapabilities,
  fullSettings,
  panelContext,
  submission,
  type SubmittedField,
} from '../../../fixtures/settings-panel';

const IMAGE = `${'ef'.repeat(32)}.webp`;
const form = (id: string): SettingsForm => {
  const value = settingsForm(id);
  if (!value) throw new Error(`missing form ${id}`);
  return value;
};
/** Submit `values` through the form's own field types, as Discord would. */
const applied = (
  target: SettingsForm,
  values: SettingsFormValues,
  ctx: PanelContext = panelContext(),
): GuildSettings => {
  const types = expectedFieldTypes(target.fields(values, ctx));
  const fields: Record<string, SubmittedField> = {};
  for (const [id, type] of types) {
    const value = values[id] ?? (type === ComponentType.TextInput ? '' : []);
    fields[id] =
      type === ComponentType.TextInput || type === ComponentType.RadioGroup
        ? { type, value: String(value) }
        : { type: type as ComponentType.StringSelect, values: [...(value as string[])] };
  }
  const draft = cloneSettings(ctx.committed);
  target.apply(draft, readSubmission(submission(fields), types), ctx);
  return draft;
};

describe('profile rotation forms', () => {
  const schedule = (values: Partial<Record<string, string>>, ctx?: PanelContext) =>
    applied(
      form('profile_rotation-schedule'),
      { enabled: 'on', min: '10', max: '60', start: '', end: '', ...values },
      ctx,
    ).profileRotation;

  it('refuses a date that is not written as YYYY-MM-DD', () => {
    for (const start of ['2026-4-1', '04/01/2026', 'tomorrow'])
      expect(() => schedule({ start })).toThrow(SettingsInputError);
  });

  it('reads the stored switch, interval and dates back into the form', () => {
    const settings = fullSettings();
    settings.profileRotation = {
      ...settings.profileRotation,
      enabled: true,
      minIntervalMinutes: 15,
      maxIntervalMinutes: 45,
      startDate: '2026-04-01',
      endDate: null,
    };
    const ctx = panelContext({ settings });
    expect(form('profile_rotation-schedule').read(settings, ctx)).toEqual({
      enabled: 'on',
      min: '15',
      max: '45',
      start: '2026-04-01',
      end: '',
    });
    settings.profileRotation.enabled = false;
    expect(form('profile_rotation-schedule').read(settings, ctx)).toMatchObject({ enabled: 'off' });
  });

  it('summarizes the state with open or closed ends of the date range', () => {
    const settings = fullSettings();
    const ctx = panelContext({ settings });
    const summary = () => form('profile_rotation-schedule').summary(settings, ctx);
    expect(summary()).toContain('disabled');
    expect(summary()).toContain('summary.rotation_always');
    settings.profileRotation.enabled = true;
    settings.profileRotation.startDate = '2026-04-01';
    expect(summary()).toContain('enabled');
    expect(summary()).toContain('"start":"2026-04-01","end":"…"');
    settings.profileRotation.startDate = null;
    settings.profileRotation.endDate = '2026-05-01';
    expect(summary()).toContain('"start":"…","end":"2026-05-01"');
  });

  it('refuses a profile once the list is full and one that arrives without its icon', () => {
    const full = fullSettings();
    full.profileRotation.profiles = Array.from({ length: 25 }, (_, index) => ({
      name: `Profile ${index}`,
      iconFile: IMAGE,
    }));
    expect(() =>
      applied(
        form('profile_rotation-add'),
        { name: 'One more', icon: [IMAGE] },
        panelContext({ settings: full }),
      ),
    ).toThrow(SettingsInputError);
    expect(() => applied(form('profile_rotation-add'), { name: 'No icon', icon: [] })).toThrow(
      GuildSettingsError,
    );
  });
});

describe('earthquake forms', () => {
  const delivery = form('earthquake-delivery');
  const withEarthquake = (patch: Partial<GuildSettings['earthquake']>) => {
    const settings = defaultGuildSettings(fullCapabilities);
    settings.earthquake = { ...settings.earthquake, ...patch };
    return settings;
  };

  it('reads each switch and the channel back into the form', () => {
    const settings = withEarthquake({
      alertsEnabled: true,
      reportsEnabled: false,
      channelId: PANEL_IDS.channel,
    });
    const ctx = panelContext({ settings });
    expect(delivery.read(settings, ctx)).toEqual({
      alerts: 'on',
      reports: 'off',
      channel: [PANEL_IDS.channel],
    });
    expect(
      delivery.read(withEarthquake({ alertsEnabled: false, reportsEnabled: true }), ctx),
    ).toMatchObject({
      alerts: 'off',
      reports: 'on',
      channel: [],
    });
  });

  it('summarizes the switches with the destination or its absence', () => {
    const none = withEarthquake({});
    expect(delivery.summary(none, panelContext({ settings: none }))).toContain(
      'summary.no_destination',
    );
    const set = withEarthquake({ channelId: PANEL_IDS.channel });
    expect(delivery.summary(set, panelContext({ settings: set }))).not.toContain(
      'summary.no_destination',
    );
  });

  it('refuses more than one channel or more than one alert role', () => {
    expect(() =>
      applied(delivery, {
        alerts: 'off',
        reports: 'off',
        channel: [PANEL_IDS.channel, PANEL_IDS.otherChannel],
      }),
    ).toThrow(GuildSettingsError);
    expect(() =>
      applied(form('earthquake-role'), { role: [PANEL_IDS.role, PANEL_IDS.guild] }),
    ).toThrow(GuildSettingsError);
  });

  it('ignores switches of sources the operator has not configured', () => {
    const settings = withEarthquake({ alertsEnabled: false, reportsEnabled: false });
    const ctx = panelContext({
      settings,
      capabilities: { ...fullCapabilities, earthquake: { alerts: false, reports: false } },
    });
    // Neither source can be switched on, so the submitted switches are ignored.
    const draft = applied(delivery, { alerts: 'on', reports: 'on', channel: [] }, ctx);
    expect(draft.earthquake).toMatchObject({ alertsEnabled: false, reportsEnabled: false });
  });

  it('reads the stored alert role back into its form', () => {
    const settings = withEarthquake({ roleId: PANEL_IDS.role });
    const ctx = panelContext({ settings });
    expect(form('earthquake-role').read(settings, ctx)).toEqual({ role: [PANEL_IDS.role] });
  });
});

describe('referencedImages', () => {
  it('lists the stored files each kind still uses', () => {
    const settings = fullSettings();
    expect(referencedImages('personas', settings)).toEqual(
      new Set(settings.personas.items.map((persona) => persona.avatarFile)),
    );
    expect(referencedImages('guild-profiles', settings)).toEqual(
      new Set(settings.profileRotation.profiles.map((profile) => profile.iconFile)),
    );
  });
});
