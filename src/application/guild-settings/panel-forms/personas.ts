/**
 * `/change_avatar` personas: add one (name, colour role, avatar upload),
 * remove some, and the server-wide cooldown. Managers only: persona paths
 * belong to no delegable category.
 */
import { escapeMarkdown } from 'discord.js';
import { GUILD_IMAGE_ENTRY_LIMIT, GuildSettingsError } from '../../../core/guild-settings';
import { canEdit, type PanelContext } from '../panel-context';
import {
  fileField,
  listOf,
  multiSelect,
  numberOf,
  roleField,
  SettingsInputError,
  textField,
  textOf,
} from '../panel-fields';
import { ids, list, raw, type SettingsForm } from './common';

const available = (ctx: PanelContext): boolean =>
  ctx.capabilities.personas === true && canEdit(ctx, 'personas.items');

const names = (ctx: PanelContext): string[] =>
  ctx.committed.personas.items.map((persona) => persona.name);

export const personaForms = (): SettingsForm[] => [
  {
    id: 'personas-add',
    group: 'group.persona_add',
    authority: 'personas.items',
    available,
    summary: (settings, ctx) =>
      settings.personas.items.length
        ? list(
            settings.personas.items.map((persona) => escapeMarkdown(persona.name)),
            ctx,
            GUILD_IMAGE_ENTRY_LIMIT,
          )
        : ctx.t('summary.personas_none'),
    read: () => ({ name: '', color_role: [] }),
    fields: (values, ctx) => [
      textField(
        'name',
        ctx.t('field.persona_name'),
        raw(values, 'name'),
        ctx.t('persona_name_hint'),
        {
          maxLength: 32,
        },
      ),
      roleField(
        'color_role',
        ctx.t('field.persona_role'),
        ids(values, 'color_role'),
        ctx,
        1,
        ctx.t('persona_role_hint'),
      ),
      fileField('avatar', ctx.t('field.persona_avatar'), ctx.t('image_hint')),
    ],
    apply: (draft, values, ctx) => {
      const name = textOf(values, 'name').trim();
      const label = ctx.t('field.persona_name');
      if (name.length === 0 || name.length > 32)
        throw new SettingsInputError(label, ctx.t('persona_name_hint'), name);
      if (draft.personas.items.some((persona) => persona.name.toLowerCase() === name.toLowerCase()))
        throw new SettingsInputError(label, ctx.t('persona_name_taken'), name);
      if (draft.personas.items.length >= GUILD_IMAGE_ENTRY_LIMIT)
        throw new SettingsInputError(label, ctx.t('persona_limit'), name);
      const role = listOf(values, 'color_role');
      const [avatarFile] = listOf(values, 'avatar');
      if (role.length > 1 || avatarFile === undefined) throw new GuildSettingsError('invalid');
      draft.personas.items.push({ name, colorRoleId: role[0] ?? null, avatarFile });
    },
    roles: [{ field: 'color_role', editor: true }],
    uploads: [
      { field: 'avatar', kind: 'personas', label: 'field.persona_avatar', hint: 'image_hint' },
    ],
  },
  {
    id: 'personas-remove',
    group: 'group.persona_remove',
    authority: 'personas.items',
    available: (ctx) => available(ctx) && ctx.committed.personas.items.length > 0,
    summary: (settings, ctx) =>
      ctx.t('summary.personas_count', { count: settings.personas.items.length }),
    read: () => ({ remove: [] }),
    fields: (values, ctx) => [
      multiSelect(
        'remove',
        ctx.t('field.persona_remove'),
        names(ctx).map((name) => ({ value: name, label: name })),
        ids(values, 'remove'),
      ),
    ],
    apply: (draft, values, ctx) => {
      const removed = new Set(listOf(values, 'remove', names(ctx)));
      draft.personas.items = draft.personas.items.filter((persona) => !removed.has(persona.name));
    },
    prunes: 'personas',
  },
  {
    id: 'personas-cooldown',
    group: 'group.persona_cooldown',
    authority: 'personas.cooldownMinutes',
    available: (ctx) =>
      ctx.capabilities.personas === true && canEdit(ctx, 'personas.cooldownMinutes'),
    summary: (settings, ctx) =>
      ctx.t('summary.persona_cooldown', { minutes: settings.personas.cooldownMinutes }),
    read: (settings) => ({ cooldown: String(settings.personas.cooldownMinutes) }),
    fields: (values, ctx) => [
      textField(
        'cooldown',
        ctx.t('parameter.personaCooldownMinutes'),
        raw(values, 'cooldown'),
        ctx.t('persona_cooldown_hint'),
      ),
    ],
    apply: (draft, values, ctx) => {
      draft.personas.cooldownMinutes = numberOf(values, 'cooldown', {
        min: 10,
        max: 1440,
        integer: true,
        label: ctx.t('parameter.personaCooldownMinutes'),
        hint: ctx.t('persona_cooldown_hint'),
      });
    },
  },
];
