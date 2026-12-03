/**
 * Server profile rotation: the schedule (switch, interval, optional date
 * range), adding a profile (name and icon upload) and removing profiles.
 * Managers only: rotation paths belong to no delegable category.
 */
import { escapeMarkdown } from 'discord.js';
import {
  GUILD_IMAGE_ENTRY_LIMIT,
  GuildSettingsError,
  PROFILE_ROTATION_MIN_MINUTES,
} from '../../../core/guild-settings';
import { canEdit, type PanelContext } from '../panel-context';
import {
  fileField,
  listOf,
  multiSelect,
  numberOf,
  oneOf,
  radio,
  SettingsInputError,
  textField,
  textOf,
} from '../panel-fields';
import { ids, list, onOff, raw, type SettingsForm } from './common';

const MAX_MINUTES = 10080;

const available = (ctx: PanelContext): boolean =>
  ctx.capabilities.profileRotation === true && canEdit(ctx, 'profileRotation.profiles');

const isCalendarDate = (value: string): boolean => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
};

/** An optional `YYYY-MM-DD` date; blank clears it. */
const dateOf = (
  values: Parameters<SettingsForm['apply']>[1],
  id: string,
  ctx: PanelContext,
): string | null => {
  const value = textOf(values, id).trim();
  if (value === '') return null;
  if (!isCalendarDate(value))
    throw new SettingsInputError(ctx.t(`field.rotation_${id}`), ctx.t('date_hint'), value);
  return value;
};

export const profileRotationForms = (): SettingsForm[] => [
  {
    id: 'profile_rotation-schedule',
    group: 'group.rotation_schedule',
    authority: 'profileRotation.enabled',
    available: (ctx) =>
      ctx.capabilities.profileRotation === true && canEdit(ctx, 'profileRotation.enabled'),
    summary: (settings, ctx) => {
      const rotation = settings.profileRotation;
      return [
        ctx.t(rotation.enabled ? 'enabled' : 'disabled'),
        ctx.t('summary.rotation_interval', {
          min: rotation.minIntervalMinutes,
          max: rotation.maxIntervalMinutes,
        }),
        rotation.startDate || rotation.endDate
          ? ctx.t('summary.rotation_dates', {
              start: rotation.startDate ?? '…',
              end: rotation.endDate ?? '…',
            })
          : ctx.t('summary.rotation_always'),
      ].join(ctx.t('summary.separator'));
    },
    read: (settings) => ({
      enabled: settings.profileRotation.enabled ? 'on' : 'off',
      min: String(settings.profileRotation.minIntervalMinutes),
      max: String(settings.profileRotation.maxIntervalMinutes),
      start: settings.profileRotation.startDate ?? '',
      end: settings.profileRotation.endDate ?? '',
    }),
    fields: (values, ctx) => [
      radio('enabled', ctx.t('field.switch'), onOff(ctx), raw(values, 'enabled')),
      textField('min', ctx.t('field.rotation_min'), raw(values, 'min'), ctx.t('interval_hint')),
      textField('max', ctx.t('field.rotation_max'), raw(values, 'max'), ctx.t('interval_hint')),
      textField('start', ctx.t('field.rotation_start'), raw(values, 'start'), ctx.t('date_hint'), {
        required: false,
        maxLength: 10,
      }),
      textField('end', ctx.t('field.rotation_end'), raw(values, 'end'), ctx.t('date_hint'), {
        required: false,
        maxLength: 10,
      }),
    ],
    apply: (draft, values, ctx) => {
      const rotation = draft.profileRotation;
      const minutes = (id: 'min' | 'max', min: number) =>
        numberOf(values, id, {
          min,
          max: MAX_MINUTES,
          integer: true,
          label: ctx.t(`field.rotation_${id}`),
          hint: ctx.t('interval_hint'),
        });
      rotation.minIntervalMinutes = minutes('min', PROFILE_ROTATION_MIN_MINUTES);
      rotation.maxIntervalMinutes = minutes('max', rotation.minIntervalMinutes);
      rotation.startDate = dateOf(values, 'start', ctx);
      rotation.endDate = dateOf(values, 'end', ctx);
      if (rotation.startDate && rotation.endDate && rotation.startDate > rotation.endDate)
        throw new SettingsInputError(
          ctx.t('field.rotation_end'),
          ctx.t('date_order_hint'),
          rotation.endDate,
        );
      rotation.enabled = oneOf(values, 'enabled', ['on', 'off']) === 'on';
      if (rotation.enabled && rotation.profiles.length === 0)
        throw new SettingsInputError(ctx.t('field.switch'), ctx.t('rotation_needs_profile'), '');
    },
  },
  {
    id: 'profile_rotation-add',
    group: 'group.rotation_add',
    authority: 'profileRotation.profiles',
    available,
    summary: (settings, ctx) =>
      settings.profileRotation.profiles.length
        ? list(
            settings.profileRotation.profiles.map((profile) => escapeMarkdown(profile.name)),
            ctx,
            GUILD_IMAGE_ENTRY_LIMIT,
          )
        : ctx.t('summary.profiles_none'),
    read: () => ({ name: '' }),
    fields: (values, ctx) => [
      textField(
        'name',
        ctx.t('field.profile_name'),
        raw(values, 'name'),
        ctx.t('profile_name_hint'),
        {
          maxLength: 100,
        },
      ),
      fileField('icon', ctx.t('field.profile_icon'), ctx.t('image_hint')),
    ],
    apply: (draft, values, ctx) => {
      const name = textOf(values, 'name').trim();
      const label = ctx.t('field.profile_name');
      if (name.length < 2 || name.length > 100)
        throw new SettingsInputError(label, ctx.t('profile_name_hint'), name);
      const profiles = draft.profileRotation.profiles;
      if (profiles.some((profile) => profile.name.toLowerCase() === name.toLowerCase()))
        throw new SettingsInputError(label, ctx.t('profile_name_taken'), name);
      if (profiles.length >= GUILD_IMAGE_ENTRY_LIMIT)
        throw new SettingsInputError(label, ctx.t('profile_limit'), name);
      const [iconFile] = listOf(values, 'icon');
      if (iconFile === undefined) throw new GuildSettingsError('invalid');
      profiles.push({ name, iconFile });
    },
    uploads: [
      { field: 'icon', kind: 'guild-profiles', label: 'field.profile_icon', hint: 'image_hint' },
    ],
  },
  {
    id: 'profile_rotation-remove',
    group: 'group.rotation_remove',
    authority: 'profileRotation.profiles',
    available: (ctx) => available(ctx) && ctx.committed.profileRotation.profiles.length > 0,
    summary: (settings, ctx) =>
      ctx.t('summary.profiles_count', { count: settings.profileRotation.profiles.length }),
    read: () => ({ remove: [] }),
    fields: (values, ctx) => [
      multiSelect(
        'remove',
        ctx.t('field.profile_remove'),
        ctx.committed.profileRotation.profiles.map((profile) => ({
          value: profile.name,
          label: profile.name,
        })),
        ids(values, 'remove'),
      ),
    ],
    apply: (draft, values, ctx) => {
      const names = ctx.committed.profileRotation.profiles.map((profile) => profile.name);
      const removed = new Set(listOf(values, 'remove', names));
      const rotation = draft.profileRotation;
      rotation.profiles = rotation.profiles.filter((profile) => !removed.has(profile.name));
      // Removing the last profile ends the rotation, which restores the server.
      if (rotation.profiles.length === 0) rotation.enabled = false;
    },
    prunes: 'guild-profiles',
  },
];
