import type {
  GuildSettings,
  GuildSettingsActor,
  OperatorCapabilities,
} from '../../core/guild-settings';
import type { Translator } from '../../core/i18n';
import { categoryForPath } from './authority';

export type PanelTranslate = (key: string, params?: Record<string, string | number>) => string;

/** Panel strings follow the editor's Discord locale, never the guild's public language. */
export const panelTranslate =
  (translator: Translator, locale: string): PanelTranslate =>
  (key, params) =>
    translator.t(
      `replies:settings.${key}`,
      params,
      locale === 'en-US' || locale === 'en-GB' || locale === 'en' ? 'en' : 'zh-TW',
    );

/** Whether `actor` may change `path`, judged against the committed access rules. */
export const canEditPanelPath = (
  actor: GuildSettingsActor,
  committed: GuildSettings,
  path: string,
): boolean => {
  const category = categoryForPath(path);
  return (
    actor.manager || (category !== undefined && committed.access.categories.includes(category))
  );
};

/**
 * Everything a panel render or form needs, gathered from memory: the
 * committed settings, the editor, and what the editor and the bot can see
 * in the guild. Building one never touches the database.
 */
export interface PanelContext {
  readonly actor: GuildSettingsActor;
  readonly capabilities: OperatorCapabilities;
  readonly t: PanelTranslate;
  /** Latest saved settings; the source of both displayed values and authority. */
  readonly committed: GuildSettings;
  readonly revision: number;
  readonly visibleChannelIds: ReadonlySet<string>;
  readonly availableRoleIds: ReadonlySet<string>;
  /** Members the bot's cache knows to be in the guild; a member who leaves is dropped. */
  readonly memberIds: ReadonlySet<string>;
  /** Whether the bot can post in `channelId` as an output destination. */
  readonly destinationUsable: (channelId: string) => boolean;
  /** Whether the bot holds Manage Server, which the profile rotation needs. */
  readonly botCanManageGuild: boolean;
}

/** `ctx.actor` may change every path in `paths`. */
export const canEdit = (ctx: PanelContext, ...paths: readonly string[]): boolean =>
  paths.every((path) => canEditPanelPath(ctx.actor, ctx.committed, path));

/** A channel mention the editor can see, or a neutral placeholder. */
export const channelLabel = (ctx: PanelContext, id: string): string =>
  ctx.visibleChannelIds.has(id) ? `<#${id}>` : ctx.t('hidden_resource');

/** A role mention for managers who can see the role, or a neutral placeholder. */
export const roleLabel = (ctx: PanelContext, id: string): string =>
  ctx.actor.manager && ctx.availableRoleIds.has(id) ? `<@&${id}>` : ctx.t('hidden_resource');

/** A user mention for managers when the user is still a member, or a neutral placeholder. */
export const userLabel = (ctx: PanelContext, id: string): string =>
  ctx.actor.manager && ctx.memberIds.has(id) ? `<@${id}>` : ctx.t('hidden_resource');
