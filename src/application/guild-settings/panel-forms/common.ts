/**
 * What every settings form shares: the form contract and the summary and
 * value helpers the per-section modules use.
 */
import type { LabelBuilder } from 'discord.js';
import type { GuildFeature, GuildSettings } from '../../../core/guild-settings';
import type { GuildImageKind } from '../../../infra/guild-images/store';
import { channelLabel, type PanelContext } from '../panel-context';
import type { Choice } from '../panel-fields';
import type { SettingsFormValues } from '../session';

export interface SettingsForm {
  /** Stable custom-ID fragment (`[\w-]`). */
  readonly id: string;
  /** Translation key of the group heading on a feature page. */
  readonly group: string;
  /** Path whose authority gates the form; the service rechecks every changed path. */
  readonly authority: string;
  available(ctx: PanelContext): boolean;
  /** One line describing the current values, shown beside "Edit". */
  summary(settings: GuildSettings, ctx: PanelContext): string;
  read(settings: GuildSettings, ctx: PanelContext): SettingsFormValues;
  fields(values: SettingsFormValues, ctx: PanelContext): LabelBuilder[];
  apply(draft: GuildSettings, values: SettingsFormValues, ctx: PanelContext): void;
  /** Channel fields whose selections are checked against the guild before applying. */
  readonly channels?: readonly { readonly field: string; readonly destination: boolean }[];
  /** Role fields checked against the guild; editor roles also reject managed roles. */
  readonly roles?: readonly { readonly field: string; readonly editor: boolean }[];
  /** User fields checked against the guild: each must be a current human member. */
  readonly users?: readonly string[];
  /**
   * Image upload fields. Before `apply`, each upload is downloaded,
   * validated and stored, and the field's value becomes the stored name;
   * `label` and `hint` are translation keys for a refusal notice.
   */
  readonly uploads?: readonly {
    readonly field: string;
    readonly kind: GuildImageKind;
    readonly label: string;
    readonly hint: string;
  }[];
  /** Images of this kind that a save may leave unreferenced, pruned after it. */
  readonly prunes?: GuildImageKind;
}

/** The stored images of `kind` that `settings` still references. */
export const referencedImages = (
  kind: GuildImageKind,
  settings: GuildSettings,
): ReadonlySet<string> =>
  new Set(
    kind === 'personas'
      ? settings.personas.items.map((persona) => persona.avatarFile)
      : settings.profileRotation.profiles.map((profile) => profile.iconFile),
  );

export const onOff = (ctx: PanelContext): Choice[] => [
  { value: 'on', label: ctx.t('enabled') },
  { value: 'off', label: ctx.t('disabled') },
];
export const list = (values: readonly string[], ctx: PanelContext, limit = 3): string =>
  values.length === 0
    ? ctx.t('not_set')
    : values.length > limit
      ? ctx.t('summary.list_more', {
          list: values.slice(0, limit).join(ctx.t('summary.list_separator')),
          count: values.length,
        })
      : values.join(ctx.t('summary.list_separator'));
export const percent = (value: number): string => `${Number((value * 100).toPrecision(12))}`;
export const raw = (values: SettingsFormValues, id: string): string => {
  const value = values[id];
  return typeof value === 'string' ? value : '';
};
export const ids = (values: SettingsFormValues, id: string): string[] => {
  const value = values[id];
  return Array.isArray(value) ? [...(value as readonly string[])] : [];
};

/** Feature output destinations that live beside the feature's switch. */
export const FEATURE_DESTINATIONS: Partial<Record<GuildFeature, 'event' | 'debug'>> = {
  guild_events: 'event',
  channel_logging: 'debug',
};

export const scopeSummary = (
  scope: GuildSettings['features'][GuildFeature],
  ctx: PanelContext,
): string => {
  const excluded = scope.excludedChannelIds.map((id) => channelLabel(ctx, id));
  if (scope.mode === 'allowlist')
    return scope.channelIds.length === 0
      ? ctx.t('summary.scope_none')
      : ctx.t(excluded.length ? 'summary.scope_only_except' : 'summary.scope_only', {
          channels: list(
            scope.channelIds.map((id) => channelLabel(ctx, id)),
            ctx,
            2,
          ),
          excluded: list(excluded, ctx, 2),
        });
  return excluded.length
    ? ctx.t('summary.scope_all_except', { excluded: list(excluded, ctx, 2) })
    : ctx.t('summary.scope_all');
};
