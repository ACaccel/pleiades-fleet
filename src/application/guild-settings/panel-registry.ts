/**
 * What the settings panel lists: tabs, and one entry per row.
 *
 * An entry with one form opens that form's modal directly; an entry with
 * several forms opens a feature page with one "Edit" group per form; the
 * history entry opens a read-only view. Adding a feature is one entry here
 * plus its forms in `panel-forms/`.
 */
import type { GuildFeature, GuildSettings } from '../../core/guild-settings';
import { channelLabel, type PanelContext } from './panel-context';
import { FEATURE_DESTINATIONS, scopeSummary, settingsForm, type SettingsForm } from './panel-forms';

export const PANEL_TABS = ['chat', 'moderation', 'activities', 'server'] as const;
export type PanelTab = (typeof PANEL_TABS)[number];

/** Row state, shown with the ok, off or warning status mark. */
export type EntryState = 'on' | 'off' | 'attention';

export interface PanelEntry {
  /** Stable custom-ID fragment and `/settings feature` value. */
  readonly id: string;
  readonly tab: PanelTab;
  /** Translation key of the row name. */
  readonly label: string;
  /** The feature switch "Turn on" flips in place, for entries that have one. */
  readonly feature?: GuildFeature;
  /** Form IDs; one opens its modal directly, several make a feature page. */
  readonly forms: readonly string[];
  /** A read-only view instead of forms. */
  readonly view?: 'history';
  /** Whether the entry exists on this deployment at all. */
  readonly deployed?: (ctx: PanelContext) => boolean;
  /** Translated subtext lines at the bottom of the feature page. */
  readonly notes?: (ctx: PanelContext) => readonly string[];
  /** One line of key parameters for the row. */
  summary(settings: GuildSettings, ctx: PanelContext): string;
  /** On/off for entries with a switch; others show no status mark. */
  enabled?(settings: GuildSettings): boolean;
  /** Why the entry cannot work as configured, or `undefined` when it can. */
  attention?(settings: GuildSettings, ctx: PanelContext): string | undefined;
  /** The form a needs-attention fix opens directly instead of the entry. */
  readonly fixForm?: string;
}

const destinationProblem = (id: string | null, ctx: PanelContext): string | undefined =>
  id === null
    ? ctx.t('attention.missing_destination')
    : ctx.destinationUsable(id)
      ? undefined
      : ctx.t('attention.destination_unusable');

const featureEntry = (
  feature: GuildFeature,
  tab: PanelTab,
  extra: Partial<Pick<PanelEntry, 'forms' | 'notes' | 'attention' | 'summary' | 'fixForm'>> = {},
): PanelEntry => {
  const destination = FEATURE_DESTINATIONS[feature];
  return {
    id: feature,
    tab,
    label: `feature.${feature}`,
    feature,
    forms: extra.forms ?? [`scope-${feature}`],
    deployed: (ctx) => ctx.capabilities.features[feature],
    ...(extra.notes ? { notes: extra.notes } : {}),
    ...(extra.fixForm ? { fixForm: extra.fixForm } : {}),
    summary:
      extra.summary ??
      ((settings, ctx) =>
        [
          ...(destination
            ? [
                settings.channels[destination]
                  ? ctx.t('summary.destination', {
                      channel: channelLabel(ctx, settings.channels[destination]),
                    })
                  : ctx.t('summary.no_destination'),
              ]
            : []),
          scopeSummary(settings.features[feature], ctx),
        ].join(ctx.t('summary.separator'))),
    enabled: (settings) => settings.features[feature].enabled,
    attention: (settings, ctx) =>
      (destination ? destinationProblem(settings.channels[destination], ctx) : undefined) ??
      extra.attention?.(settings, ctx),
  };
};

const formSummary = (id: string) => (settings: GuildSettings, ctx: PanelContext) =>
  settingsForm(id)?.summary(settings, ctx) ?? '';
const joined =
  (...parts: ((settings: GuildSettings, ctx: PanelContext) => string)[]) =>
  (settings: GuildSettings, ctx: PanelContext): string =>
    parts
      .map((part) => part(settings, ctx))
      .filter(Boolean)
      .join(ctx.t('summary.separator'));
const scopeOf = (feature: GuildFeature) => (settings: GuildSettings, ctx: PanelContext) =>
  scopeSummary(settings.features[feature], ctx);
/** Flags a configured role list whose roles were all deleted. */
const allRolesDeleted =
  (roles: (settings: GuildSettings) => readonly string[], reason: string) =>
  (settings: GuildSettings, ctx: PanelContext): string | undefined => {
    const ids = roles(settings);
    return ids.length > 0 && !ids.some((id) => ctx.availableRoleIds.has(id))
      ? ctx.t(reason)
      : undefined;
  };
const missingVoterRoles = (section: 'moderationVote' | 'threadVote') =>
  allRolesDeleted((settings) => settings[section].voterRoleIds, 'attention.voter_roles_missing');
/**
 * An empty list falls back to the server's managers; a list whose members
 * all left and whose roles were all deleted leaves claims without reviewers.
 */
const missingClaimReviewers = (settings: GuildSettings, ctx: PanelContext): string | undefined => {
  const { claimReviewerUserIds: users, claimReviewerRoleIds: roles } = settings.threadManagement;
  if (users.length === 0 && roles.length === 0) return undefined;
  return users.some((id) => ctx.memberIds.has(id)) ||
    roles.some((id) => ctx.availableRoleIds.has(id))
    ? undefined
    : ctx.t('attention.claim_reviewers_missing');
};

export const PANEL_ENTRIES: readonly PanelEntry[] = [
  featureEntry('auto_reply', 'chat', {
    forms: ['scope-auto_reply', 'auto_reply-behaviors', 'auto_reply-rate'],
    summary: joined(scopeOf('auto_reply'), formSummary('auto_reply-rate')),
    attention: (settings, ctx) =>
      ['keywords', 'random', 'dice', 'reactions'].some(
        (key) => settings.autoReply[key as 'keywords'],
      )
        ? undefined
        : ctx.t('attention.no_behaviors'),
  }),
  featureEntry('social_preview', 'chat', {
    forms: ['scope-social_preview', 'social-providers', 'social-display'],
    summary: joined(formSummary('social-providers'), (settings, ctx) =>
      ctx.t('summary.per_message', { count: settings.socialPreview.maxUrlsPerMessage }),
    ),
    attention: (settings, ctx) =>
      settings.socialPreview.providers.some((provider) =>
        ctx.capabilities.socialProviders.includes(provider),
      )
        ? undefined
        : ctx.t('attention.no_providers'),
  }),
  featureEntry('talk', 'chat'),
  featureEntry('entertainment', 'chat', {
    forms: [
      'scope-entertainment',
      'entertainment-commands',
      'entertainment-slash',
      'entertainment-menu',
    ],
    summary: joined(scopeOf('entertainment'), formSummary('entertainment-commands')),
  }),
  {
    id: 'personas',
    tab: 'chat',
    label: 'entry.personas',
    forms: ['personas-add', 'personas-remove', 'personas-cooldown'],
    deployed: (ctx) => ctx.capabilities.personas === true,
    notes: (ctx) => [ctx.t('personas_note')],
    summary: joined(formSummary('personas-add'), formSummary('personas-cooldown')),
    attention: (settings, ctx) =>
      settings.personas.items.some(
        (persona) => persona.colorRoleId !== null && !ctx.availableRoleIds.has(persona.colorRoleId),
      )
        ? ctx.t('attention.persona_roles_missing')
        : undefined,
  },
  featureEntry('guild_events', 'moderation'),
  featureEntry('channel_logging', 'moderation'),
  featureEntry('moderation_vote', 'moderation', {
    forms: [
      'scope-moderation_vote',
      'moderation-threshold',
      'moderation-timing',
      'moderation-roles',
    ],
    summary: joined(
      formSummary('moderation-threshold'),
      formSummary('moderation-timing'),
      formSummary('moderation-roles'),
    ),
    notes: (ctx) => [ctx.t('moderation_threshold_note')],
    attention: missingVoterRoles('moderationVote'),
  }),
  featureEntry('thread_management', 'moderation', {
    forms: ['scope-thread_management', 'thread_management-reviewers'],
    summary: joined(scopeOf('thread_management'), formSummary('thread_management-reviewers')),
    notes: (ctx) => [ctx.t('thread_management_note')],
    attention: missingClaimReviewers,
    fixForm: 'thread_management-reviewers',
  }),
  featureEntry('thread_vote', 'moderation', {
    forms: [
      'scope-thread_vote',
      'thread_vote-threshold',
      'thread_vote-timing',
      'thread_vote-roles',
    ],
    summary: joined(formSummary('thread_vote-threshold'), formSummary('thread_vote-timing')),
    notes: (ctx) => [ctx.t('thread_vote_threshold_note')],
    attention: missingVoterRoles('threadVote'),
  }),
  featureEntry('announcements', 'moderation', {
    forms: ['scope-announcements', 'announcements-roles'],
    summary: joined(scopeOf('announcements'), formSummary('announcements-roles')),
    notes: (ctx) => [ctx.t('announcements_note')],
    attention: allRolesDeleted(
      (settings) => settings.announcements.publisherRoleIds,
      'attention.publisher_roles_missing',
    ),
  }),
  featureEntry('activities', 'activities', { notes: (ctx) => [ctx.t('lifecycle')] }),
  featureEntry('giveaways', 'activities', { notes: (ctx) => [ctx.t('lifecycle')] }),
  featureEntry('roll_call', 'activities'),
  featureEntry('temp_roles', 'activities', { notes: (ctx) => [ctx.t('lifecycle')] }),
  featureEntry('role_panels', 'activities'),
  featureEntry('reports', 'activities'),
  {
    id: 'earthquake',
    tab: 'server',
    label: 'entry.earthquake',
    forms: ['earthquake-delivery', 'earthquake-role'],
    deployed: (ctx) => ctx.capabilities.earthquake !== undefined,
    notes: (ctx) => [
      ctx.t('earthquake_notice'),
      ...(ctx.capabilities.earthquake?.alerts ? [] : [ctx.t('earthquake_alerts_unavailable')]),
      ...(ctx.capabilities.earthquake?.reports ? [] : [ctx.t('earthquake_reports_unavailable')]),
    ],
    summary: formSummary('earthquake-delivery'),
    enabled: (settings) => settings.earthquake.alertsEnabled || settings.earthquake.reportsEnabled,
    attention: (settings, ctx) => destinationProblem(settings.earthquake.channelId, ctx),
  },
  {
    id: 'profile_rotation',
    tab: 'server',
    label: 'entry.profile_rotation',
    forms: ['profile_rotation-schedule', 'profile_rotation-add', 'profile_rotation-remove'],
    deployed: (ctx) => ctx.capabilities.profileRotation === true,
    notes: (ctx) => [ctx.t('profile_rotation_note')],
    summary: joined(formSummary('profile_rotation-schedule'), (settings, ctx) =>
      ctx.t('summary.profiles_count', { count: settings.profileRotation.profiles.length }),
    ),
    enabled: (settings) => settings.profileRotation.enabled,
    attention: (_settings, ctx) =>
      ctx.botCanManageGuild ? undefined : ctx.t('attention.manage_guild_missing'),
    fixForm: 'profile_rotation-schedule',
  },
  {
    id: 'access',
    tab: 'server',
    label: 'entry.access',
    forms: ['access'],
    summary: formSummary('access'),
    attention: (settings, ctx) =>
      settings.access.mode === 'roles' &&
      !settings.access.roleIds.some((id) => ctx.availableRoleIds.has(id))
        ? ctx.t('attention.editor_roles_missing')
        : undefined,
  },
  {
    id: 'general',
    tab: 'server',
    label: 'entry.general',
    forms: ['general'],
    summary: formSummary('general'),
  },
  {
    id: 'channels',
    tab: 'server',
    label: 'entry.channels',
    forms: ['channels'],
    summary: formSummary('channels'),
    // Event and command-log destinations are reported on their feature rows.
    attention: (settings, ctx) =>
      settings.features.giveaways.enabled &&
      settings.channels.giveaway !== null &&
      !ctx.destinationUsable(settings.channels.giveaway)
        ? ctx.t('attention.giveaway_destination_unusable')
        : undefined,
  },
  {
    id: 'history',
    tab: 'server',
    label: 'entry.history',
    forms: [],
    view: 'history',
    summary: (_settings, ctx) => ctx.t('summary.history', { revision: ctx.revision }),
  },
];

const ENTRIES: ReadonlyMap<string, PanelEntry> = new Map(
  PANEL_ENTRIES.map((entry) => [entry.id, entry]),
);

/** The entry with `id`, or `undefined` for an unknown or forged identifier. */
export const panelEntry = (id: string): PanelEntry | undefined => ENTRIES.get(id);

/** The entry's forms this editor may open on this deployment. */
export const entryForms = (entry: PanelEntry, ctx: PanelContext): SettingsForm[] =>
  entry.forms
    .map(settingsForm)
    .filter((form): form is SettingsForm => form !== undefined && form.available(ctx));

/** Whether the entry is deployed and the editor can open at least part of it. */
export const entryVisible = (entry: PanelEntry, ctx: PanelContext): boolean =>
  (entry.deployed?.(ctx) ?? true) &&
  (entry.view !== undefined || entryForms(entry, ctx).length > 0);

/**
 * Whether "Turn on" can enable the entry's switch without a form: a simple
 * feature whose output destination, if it has one, already works.
 */
export const canEnableInPlace = (entry: PanelEntry, ctx: PanelContext): boolean => {
  if (!entry.feature || !opensModal(entry)) return false;
  const destination = FEATURE_DESTINATIONS[entry.feature];
  const channel = destination ? ctx.committed.channels[destination] : undefined;
  return channel === undefined || (channel !== null && ctx.destinationUsable(channel));
};

/** Whether pressing the entry opens a modal (one form) rather than a page. */
export const opensModal = (entry: PanelEntry): boolean =>
  entry.view === undefined && entry.forms.length === 1;

export const entryState = (
  entry: PanelEntry,
  settings: GuildSettings,
  ctx: PanelContext,
): EntryState | undefined => {
  const attention = entry.attention?.(settings, ctx);
  if (!entry.enabled) return attention ? 'attention' : undefined;
  if (!entry.enabled(settings)) return 'off';
  return attention ? 'attention' : 'on';
};

/** Visible entries that cannot work as configured, with the reason. */
export const attentionItems = (
  settings: GuildSettings,
  ctx: PanelContext,
): { readonly entry: PanelEntry; readonly reason: string }[] =>
  PANEL_ENTRIES.filter((entry) => entryVisible(entry, ctx)).flatMap((entry) => {
    const reason =
      entryState(entry, settings, ctx) === 'attention'
        ? entry.attention?.(settings, ctx)
        : undefined;
    return reason ? [{ entry, reason }] : [];
  });

/** Tabs that hold at least one visible entry for this editor. */
export const visibleTabs = (ctx: PanelContext): PanelTab[] =>
  PANEL_TABS.filter((tab) =>
    PANEL_ENTRIES.some((entry) => entry.tab === tab && entryVisible(entry, ctx)),
  );
