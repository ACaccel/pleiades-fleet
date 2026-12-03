/** Server-wide forms: settings access, language and time zone, output channels. */
import { CATEGORIES, GuildSettingsError } from '../../../core/guild-settings';
import { canEdit, channelLabel, roleLabel } from '../panel-context';
import {
  channelField,
  checkboxes,
  listOf,
  oneOf,
  radio,
  roleField,
  SettingsInputError,
  textField,
  textOf,
} from '../panel-fields';
import { ids, list, raw, type SettingsForm } from './common';

const LANGUAGES = ['inherit', 'en', 'zh-TW'] as const;
const AUDIENCES = ['managers', 'roles', 'everyone'] as const;
const DESTINATIONS = ['debug', 'event', 'giveaway'] as const;
const isTimeZone = (value: string): boolean => {
  if (/^[+-]/.test(value)) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: value }).format();
    return true;
  } catch {
    return false;
  }
};
export const serverForms = (): SettingsForm[] => [
  {
    id: 'access',
    group: 'entry.access',
    authority: 'access.mode',
    available: (ctx) => canEdit(ctx, 'access.mode'),
    summary: (settings, ctx) =>
      [
        ctx.t(`mode.${settings.access.mode}`),
        ...(settings.access.mode === 'roles'
          ? [
              list(
                settings.access.roleIds.map((id) => roleLabel(ctx, id)),
                ctx,
              ),
            ]
          : []),
        settings.access.mode === 'managers'
          ? ''
          : ctx.t('summary.grants', { count: settings.access.categories.length }),
      ]
        .filter(Boolean)
        .join(ctx.t('summary.separator')),
    read: (settings) => ({
      audience: settings.access.mode,
      roles: [...settings.access.roleIds],
      grants: [...settings.access.categories],
    }),
    fields: (values, ctx) => [
      radio(
        'audience',
        ctx.t('audience'),
        AUDIENCES.map((value) => ({ value, label: ctx.t(`mode.${value}`) })),
        raw(values, 'audience'),
        ctx.t('field.audience_hint'),
      ),
      roleField(
        'roles',
        ctx.t('roles'),
        ids(values, 'roles'),
        ctx,
        25,
        ctx.t('field.editor_roles_hint'),
      ),
      checkboxes(
        'grants',
        ctx.t('grants'),
        CATEGORIES.map((value) => ({ value, label: ctx.t(`grant.${value}`) })),
        ids(values, 'grants'),
      ),
    ],
    apply: (draft, values, ctx) => {
      draft.access.mode = oneOf(values, 'audience', AUDIENCES);
      draft.access.roleIds = listOf(values, 'roles');
      if (draft.access.mode === 'roles' && draft.access.roleIds.length === 0)
        throw new SettingsInputError(
          ctx.t('roles'),
          ctx.t('field.editor_roles_required'),
          ctx.t('not_set'),
        );
      const grants = listOf(values, 'grants', CATEGORIES);
      draft.access.categories = CATEGORIES.filter((value) => grants.includes(value));
    },
    roles: [{ field: 'roles', editor: true }],
  },
  {
    id: 'general',
    group: 'entry.general',
    authority: 'general.language',
    available: (ctx) => canEdit(ctx, 'general.language'),
    summary: (settings, ctx) =>
      [
        ctx.t(`language.${settings.general.language}`),
        settings.general.timeZone ?? ctx.t('summary.time_zone_inherit'),
      ].join(ctx.t('summary.separator')),
    read: (settings) => ({
      language: settings.general.language,
      time_zone: settings.general.timeZone ?? '',
    }),
    fields: (values, ctx) => [
      radio(
        'language',
        ctx.t('parameter.language'),
        LANGUAGES.map((value) => ({ value, label: ctx.t(`language.${value}`) })),
        raw(values, 'language'),
      ),
      textField(
        'time_zone',
        ctx.t('parameter.timeZone'),
        raw(values, 'time_zone'),
        ctx.t('time_zone_hint'),
        {
          required: false,
          maxLength: 100,
        },
      ),
    ],
    apply: (draft, values, ctx) => {
      draft.general.language = oneOf(values, 'language', LANGUAGES);
      const zone = textOf(values, 'time_zone').trim();
      if (zone && !isTimeZone(zone))
        throw new SettingsInputError(ctx.t('parameter.timeZone'), ctx.t('time_zone_hint'), zone);
      draft.general.timeZone = zone || null;
    },
  },
  {
    id: 'channels',
    group: 'entry.channels',
    authority: 'channels.debug',
    available: (ctx) => canEdit(ctx, 'channels.debug'),
    summary: (settings, ctx) =>
      DESTINATIONS.map((destination) =>
        ctx.t('summary.destination_named', {
          destination: ctx.t(`destination.${destination}`),
          channel: settings.channels[destination]
            ? channelLabel(ctx, settings.channels[destination])
            : ctx.t('not_set'),
        }),
      ).join(ctx.t('summary.separator')),
    read: (settings) =>
      Object.fromEntries(
        DESTINATIONS.map((destination) => [
          destination,
          settings.channels[destination] ? [settings.channels[destination]] : [],
        ]),
      ),
    fields: (values, ctx) =>
      DESTINATIONS.map((destination) =>
        channelField(
          destination,
          ctx.t(`destination.${destination}`),
          ids(values, destination),
          ctx,
          true,
          ctx.t(`field.destination_${destination}_hint`),
        ),
      ),
    apply: (draft, values) => {
      for (const destination of DESTINATIONS) {
        const selected = listOf(values, destination);
        if (selected.length > 1) throw new GuildSettingsError('invalid');
        draft.channels[destination] = selected[0] ?? null;
      }
    },
    channels: DESTINATIONS.map((field) => ({ field, destination: true })),
  },
];
