/** Earthquake delivery and alert role. */
import { GuildSettingsError } from '../../../core/guild-settings';
import { canEdit, channelLabel, roleLabel } from '../panel-context';
import { channelField, listOf, oneOf, radio, roleField, SettingsInputError } from '../panel-fields';
import { ids, onOff, raw, type SettingsForm } from './common';

const EARTHQUAKE_KINDS = [
  ['alerts', 'alertsEnabled'],
  ['reports', 'reportsEnabled'],
] as const;
export const earthquakeForms = (): SettingsForm[] => [
  {
    id: 'earthquake-delivery',
    group: 'group.delivery',
    authority: 'earthquake.channelId',
    available: (ctx) =>
      ctx.capabilities.earthquake !== undefined && canEdit(ctx, 'earthquake.channelId'),
    summary: (settings, ctx) =>
      [
        ...EARTHQUAKE_KINDS.map(
          ([, key]) =>
            `${ctx.t(`parameter.${key}`)} ${ctx.t(settings.earthquake[key] ? 'enabled' : 'disabled')}`,
        ),
        settings.earthquake.channelId
          ? channelLabel(ctx, settings.earthquake.channelId)
          : ctx.t('summary.no_destination'),
      ].join(ctx.t('summary.separator')),
    read: (settings) => ({
      alerts: settings.earthquake.alertsEnabled ? 'on' : 'off',
      reports: settings.earthquake.reportsEnabled ? 'on' : 'off',
      channel: settings.earthquake.channelId ? [settings.earthquake.channelId] : [],
    }),
    fields: (values, ctx) => [
      // A source the operator has not configured can only be turned off.
      ...EARTHQUAKE_KINDS.filter(
        ([kind, key]) =>
          ctx.capabilities.earthquake?.[kind] === true || ctx.committed.earthquake[key],
      ).map(([kind, key]) => radio(kind, ctx.t(`parameter.${key}`), onOff(ctx), raw(values, kind))),
      channelField(
        'channel',
        ctx.t('parameter.earthquakeChannelId'),
        ids(values, 'channel'),
        ctx,
        true,
        ctx.t('field.earthquake_channel_hint'),
      ),
    ],
    apply: (draft, values, ctx) => {
      for (const [kind, key] of EARTHQUAKE_KINDS) {
        if (ctx.capabilities.earthquake?.[kind] !== true && !ctx.committed.earthquake[key])
          continue;
        const enabled = oneOf(values, kind, ['on', 'off']) === 'on';
        if (
          enabled &&
          ctx.capabilities.earthquake?.[kind] !== true &&
          !ctx.committed.earthquake[key]
        )
          throw new GuildSettingsError('invalid');
        draft.earthquake[key] = enabled;
      }
      const channel = listOf(values, 'channel');
      if (channel.length > 1) throw new GuildSettingsError('invalid');
      draft.earthquake.channelId = channel[0] ?? null;
      if (
        (draft.earthquake.alertsEnabled || draft.earthquake.reportsEnabled) &&
        !draft.earthquake.channelId
      )
        throw new SettingsInputError(
          ctx.t('parameter.earthquakeChannelId'),
          ctx.t('field.earthquake_channel_hint'),
          ctx.t('not_set'),
        );
    },
    channels: [{ field: 'channel', destination: true }],
  },
  {
    id: 'earthquake-role',
    group: 'group.alert_role',
    authority: 'earthquake.roleId',
    available: (ctx) =>
      ctx.capabilities.earthquake !== undefined && canEdit(ctx, 'earthquake.roleId'),
    summary: (settings, ctx) =>
      settings.earthquake.roleId
        ? roleLabel(ctx, settings.earthquake.roleId)
        : ctx.t('summary.role_none'),
    read: (settings) => ({ role: settings.earthquake.roleId ? [settings.earthquake.roleId] : [] }),
    fields: (values, ctx) => [
      roleField(
        'role',
        ctx.t('parameter.earthquakeRoleId'),
        ids(values, 'role'),
        ctx,
        1,
        ctx.t('field.alert_role_hint'),
      ),
    ],
    apply: (draft, values) => {
      const role = listOf(values, 'role');
      if (role.length > 1) throw new GuildSettingsError('invalid');
      draft.earthquake.roleId = role[0] ?? null;
    },
    roles: [{ field: 'role', editor: false }],
  },
];
