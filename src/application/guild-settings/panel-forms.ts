/**
 * Settings forms: one modal each, at most five fields, saved on submit.
 *
 * A form reads current settings into raw values, renders fields from raw
 * values (current or previously submitted) and applies submitted values to
 * a settings copy. Every form here is reachable from exactly one panel
 * entry or feature-page group; see `panel-registry.ts`.
 */
import type { LabelBuilder } from 'discord.js';
import {
  CATEGORIES,
  ENTERTAINMENT_COMMANDS,
  FEATURES,
  GuildSettingsError,
  VOTE_THRESHOLD_MODES,
  type EntertainmentCommand,
  type GuildFeature,
  type GuildSettings,
} from '../../core/guild-settings';
import { canEdit, channelLabel, roleLabel, userLabel, type PanelContext } from './panel-context';
import {
  channelField,
  checkboxes,
  listOf,
  multiSelect,
  numberOf,
  oneOf,
  radio,
  roleField,
  SettingsInputError,
  textField,
  textOf,
  userField,
  type Choice,
} from './panel-fields';
import type { SettingsFormValues } from './session';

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
}

const onOff = (ctx: PanelContext): Choice[] => [
  { value: 'on', label: ctx.t('enabled') },
  { value: 'off', label: ctx.t('disabled') },
];
const list = (values: readonly string[], ctx: PanelContext, limit = 3): string =>
  values.length === 0
    ? ctx.t('not_set')
    : values.length > limit
      ? ctx.t('summary.list_more', {
          list: values.slice(0, limit).join(ctx.t('summary.list_separator')),
          count: values.length,
        })
      : values.join(ctx.t('summary.list_separator'));
const percent = (value: number): string => `${Number((value * 100).toPrecision(12))}`;
const raw = (values: SettingsFormValues, id: string): string => {
  const value = values[id];
  return typeof value === 'string' ? value : '';
};
const ids = (values: SettingsFormValues, id: string): string[] => {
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

const scopeForm = (feature: GuildFeature): SettingsForm => {
  const destination = FEATURE_DESTINATIONS[feature];
  return {
    id: `scope-${feature}`,
    group: 'group.scope',
    authority: `features.${feature}.enabled`,
    available: (ctx) =>
      ctx.capabilities.features[feature] &&
      canEdit(
        ctx,
        `features.${feature}.enabled`,
        ...(destination ? [`channels.${destination}`] : []),
      ),
    summary: (settings, ctx) =>
      [
        ctx.t(settings.features[feature].enabled ? 'enabled' : 'disabled'),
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
      ].join(ctx.t('summary.separator')),
    read: (settings) => {
      const scope = settings.features[feature];
      const target = destination ? settings.channels[destination] : null;
      return {
        enabled: scope.enabled ? 'on' : 'off',
        mode: scope.mode,
        allowed: [...scope.channelIds],
        excluded: [...scope.excludedChannelIds],
        ...(destination ? { destination: target ? [target] : [] } : {}),
      };
    },
    fields: (values, ctx) => [
      radio('enabled', ctx.t('field.switch'), onOff(ctx), raw(values, 'enabled')),
      ...(destination
        ? [
            channelField(
              'destination',
              ctx.t(`destination.${destination}`),
              ids(values, 'destination'),
              ctx,
              true,
              ctx.t('field.destination_hint'),
            ),
          ]
        : []),
      radio(
        'mode',
        ctx.t('field.scope_mode'),
        ['all', 'allowlist'].map((value) => ({ value, label: ctx.t(`scope_mode.${value}`) })),
        raw(values, 'mode'),
      ),
      channelField(
        'allowed',
        ctx.t('field.allowed'),
        ids(values, 'allowed'),
        ctx,
        false,
        ctx.t('field.allowed_hint'),
      ),
      channelField(
        'excluded',
        ctx.t('field.excluded'),
        ids(values, 'excluded'),
        ctx,
        false,
        ctx.t('scope_note'),
      ),
    ],
    apply: (draft, values, ctx) => {
      const scope = draft.features[feature];
      scope.enabled = oneOf(values, 'enabled', ['on', 'off']) === 'on';
      scope.mode = oneOf(values, 'mode', ['all', 'allowlist'] as const);
      for (const [field, key] of [
        ['allowed', 'channelIds'],
        ['excluded', 'excludedChannelIds'],
      ] as const) {
        // Delegated editors cannot see or remove channels hidden from them.
        const retained = ctx.actor.manager
          ? []
          : scope[key].filter((id) => !ctx.visibleChannelIds.has(id));
        scope[key] = [...new Set([...retained, ...listOf(values, field)])];
      }
      if (destination) {
        const selected = listOf(values, 'destination');
        if (selected.length > 1) throw new GuildSettingsError('invalid');
        draft.channels[destination] = selected[0] ?? null;
      }
    },
    channels: [
      { field: 'allowed', destination: false },
      { field: 'excluded', destination: false },
      ...(destination ? [{ field: 'destination', destination: true }] : []),
    ],
  };
};

const BEHAVIORS = ['keywords', 'random', 'dice', 'reactions'] as const;
const autoReplyForms: SettingsForm[] = [
  {
    id: 'auto_reply-behaviors',
    group: 'group.behaviors',
    authority: 'autoReply.keywords',
    available: (ctx) => canEdit(ctx, 'autoReply.keywords'),
    summary: (settings, ctx) => {
      const on = BEHAVIORS.filter((key) => settings.autoReply[key]);
      return on.length
        ? on.map((key) => ctx.t(`behavior.${key}`)).join(ctx.t('summary.list_separator'))
        : ctx.t('summary.none');
    },
    read: (settings) => ({ behaviors: BEHAVIORS.filter((key) => settings.autoReply[key]) }),
    fields: (values, ctx) => [
      checkboxes(
        'behaviors',
        ctx.t('behaviors'),
        BEHAVIORS.map((value) => ({ value, label: ctx.t(`behavior.${value}`) })),
        ids(values, 'behaviors'),
      ),
    ],
    apply: (draft, values) => {
      const selected = listOf(values, 'behaviors', BEHAVIORS);
      for (const key of BEHAVIORS) draft.autoReply[key] = selected.includes(key);
    },
  },
  {
    id: 'auto_reply-rate',
    group: 'group.rate',
    authority: 'autoReply.probability',
    available: (ctx) => canEdit(ctx, 'autoReply.probability'),
    summary: (settings, ctx) =>
      ctx.t('summary.auto_rate', {
        probability: percent(settings.autoReply.probability),
        seconds: settings.autoReply.cooldownSeconds,
      }),
    read: (settings) => ({
      probability: percent(settings.autoReply.probability),
      cooldown: String(settings.autoReply.cooldownSeconds),
    }),
    fields: (values, ctx) => [
      textField(
        'probability',
        ctx.t('probability'),
        raw(values, 'probability'),
        ctx.t('field.probability_hint', { max: percent(ctx.capabilities.maxRandomProbability) }),
      ),
      textField(
        'cooldown',
        ctx.t('cooldown'),
        raw(values, 'cooldown'),
        ctx.t('field.reply_cooldown_hint', { min: ctx.capabilities.minCooldownSeconds }),
      ),
    ],
    apply: (draft, values, ctx) => {
      const current = ctx.committed.autoReply;
      draft.autoReply.probability =
        numberOf(values, 'probability', {
          min: 0,
          max: Math.max(ctx.capabilities.maxRandomProbability, current.probability) * 100,
          integer: false,
          label: ctx.t('probability'),
          hint: ctx.t('field.probability_hint', {
            max: percent(ctx.capabilities.maxRandomProbability),
          }),
        }) / 100;
      draft.autoReply.cooldownSeconds = numberOf(values, 'cooldown', {
        min: Math.min(ctx.capabilities.minCooldownSeconds, current.cooldownSeconds),
        max: 86400,
        integer: true,
        label: ctx.t('cooldown'),
        hint: ctx.t('field.reply_cooldown_hint', { min: ctx.capabilities.minCooldownSeconds }),
      });
    },
  },
];

const STRATEGIES = ['leave', 'suppress', 'delete'] as const;
const socialForms: SettingsForm[] = [
  {
    id: 'social-providers',
    group: 'group.providers',
    authority: 'socialPreview.providers',
    available: (ctx) =>
      ctx.capabilities.socialProviders.length > 0 && canEdit(ctx, 'socialPreview.providers'),
    summary: (settings, ctx) =>
      settings.socialPreview.providers.length
        ? list(
            settings.socialPreview.providers.map((value) => ctx.t(`provider.${value}`)),
            ctx,
            4,
          )
        : ctx.t('summary.none'),
    read: (settings) => ({ providers: [...settings.socialPreview.providers] }),
    fields: (values, ctx) => [
      multiSelect(
        'providers',
        ctx.t('providers'),
        ctx.capabilities.socialProviders
          .slice(0, 25)
          .map((value) => ({ value, label: ctx.t(`provider.${value}`) })),
        ids(values, 'providers'),
      ),
    ],
    apply: (draft, values, ctx) => {
      draft.socialPreview.providers = listOf(values, 'providers', ctx.capabilities.socialProviders);
    },
  },
  {
    id: 'social-display',
    group: 'group.display',
    authority: 'socialPreview.videoEnabled',
    available: (ctx) => canEdit(ctx, 'socialPreview.videoEnabled'),
    summary: (settings, ctx) =>
      [
        ctx.t(settings.socialPreview.videoEnabled ? 'summary.video_on' : 'summary.video_off'),
        ctx.t(`strategies.${settings.socialPreview.originalMessageStrategy}`),
        ctx.t('summary.per_message', { count: settings.socialPreview.maxUrlsPerMessage }),
      ].join(ctx.t('summary.separator')),
    read: (settings) => ({
      video: settings.socialPreview.videoEnabled ? 'on' : 'off',
      strategy: settings.socialPreview.originalMessageStrategy,
      max_urls: String(settings.socialPreview.maxUrlsPerMessage),
    }),
    fields: (values, ctx) => {
      const manager = ctx.actor.manager;
      const strategies = manager ? STRATEGIES : STRATEGIES.filter((value) => value !== 'delete');
      return [
        radio('video', ctx.t('video'), onOff(ctx), raw(values, 'video')),
        ...(manager || ctx.committed.socialPreview.originalMessageStrategy !== 'delete'
          ? [
              radio(
                'strategy',
                ctx.t('strategy'),
                strategies.map((value) => ({ value, label: ctx.t(`strategies.${value}`) })),
                raw(values, 'strategy'),
              ),
            ]
          : []),
        ...(manager
          ? [
              textField(
                'max_urls',
                ctx.t('max_urls'),
                raw(values, 'max_urls'),
                ctx.t('max_urls_range', { max: Math.min(5, ctx.capabilities.maxPreviewUrls) }),
              ),
            ]
          : []),
      ];
    },
    apply: (draft, values, ctx) => {
      const manager = ctx.actor.manager;
      draft.socialPreview.videoEnabled = oneOf(values, 'video', ['on', 'off']) === 'on';
      if (manager || ctx.committed.socialPreview.originalMessageStrategy !== 'delete')
        draft.socialPreview.originalMessageStrategy = oneOf(
          values,
          'strategy',
          manager ? STRATEGIES : STRATEGIES.filter((value) => value !== 'delete'),
        );
      if (manager) {
        const max = Math.min(5, ctx.capabilities.maxPreviewUrls);
        draft.socialPreview.maxUrlsPerMessage = numberOf(values, 'max_urls', {
          min: 1,
          max,
          integer: true,
          label: ctx.t('max_urls'),
          hint: ctx.t('max_urls_range', { max }),
        });
      }
    },
  },
];

const SLASH_COMMANDS = ENTERTAINMENT_COMMANDS.filter((command) => !command.startsWith('menu_'));
const MENU_COMMANDS = ENTERTAINMENT_COMMANDS.filter((command) => command.startsWith('menu_'));
const cooldownForm = (
  id: string,
  group: string,
  commands: readonly EntertainmentCommand[],
): SettingsForm => ({
  id,
  group,
  authority: 'entertainment.gay.cooldownSeconds',
  available: (ctx) => canEdit(ctx, 'entertainment.gay.cooldownSeconds'),
  summary: (settings, ctx) => {
    const cooled = commands.filter(
      (command) => settings.entertainment[command].cooldownSeconds > 0,
    );
    return cooled.length
      ? cooled
          .map((command) =>
            ctx.t('summary.cooldown_item', {
              command: ctx.t(`entertainment_command.${command}`),
              seconds: settings.entertainment[command].cooldownSeconds,
            }),
          )
          .join(ctx.t('summary.separator'))
      : ctx.t('summary.no_cooldown');
  },
  read: (settings) =>
    Object.fromEntries(
      commands.map((command) => [command, String(settings.entertainment[command].cooldownSeconds)]),
    ),
  fields: (values, ctx) =>
    commands.map((command) =>
      textField(
        command,
        ctx.t(`entertainment_command.${command}`),
        raw(values, command),
        ctx.t('cooldown_range'),
      ),
    ),
  apply: (draft, values, ctx) => {
    for (const command of commands)
      draft.entertainment[command].cooldownSeconds = numberOf(values, command, {
        min: 0,
        max: 86400,
        integer: true,
        label: ctx.t(`entertainment_command.${command}`),
        hint: ctx.t('cooldown_range'),
      });
  },
});
const entertainmentForms: SettingsForm[] = [
  {
    id: 'entertainment-commands',
    group: 'group.commands',
    authority: 'entertainment.gay.enabled',
    available: (ctx) => canEdit(ctx, 'entertainment.gay.enabled'),
    summary: (settings, ctx) => {
      const off = ENTERTAINMENT_COMMANDS.filter(
        (command) => !settings.entertainment[command].enabled,
      );
      return off.length
        ? ctx.t('summary.commands_off', {
            list: list(
              off.map((command) => ctx.t(`entertainment_command.${command}`)),
              ctx,
            ),
          })
        : ctx.t('summary.commands_all_on');
    },
    read: (settings) => ({
      commands: ENTERTAINMENT_COMMANDS.filter((command) => settings.entertainment[command].enabled),
    }),
    fields: (values, ctx) => [
      checkboxes(
        'commands',
        ctx.t('field.commands'),
        ENTERTAINMENT_COMMANDS.map((value) => ({
          value,
          label: ctx.t(`entertainment_command.${value}`),
        })),
        ids(values, 'commands'),
      ),
    ],
    apply: (draft, values) => {
      const selected = listOf(values, 'commands', ENTERTAINMENT_COMMANDS);
      for (const command of ENTERTAINMENT_COMMANDS)
        draft.entertainment[command].enabled = selected.includes(command);
    },
  },
  cooldownForm('entertainment-slash', 'group.slash_cooldowns', SLASH_COMMANDS),
  cooldownForm('entertainment-menu', 'group.menu_cooldowns', MENU_COMMANDS),
];

type VoteSection = 'moderationVote' | 'threadVote';
const voteSummary = (vote: GuildSettings[VoteSection], ctx: PanelContext): string =>
  vote.thresholdMode === 'fixed'
    ? ctx.t('summary.vote_fixed', { count: vote.threshold })
    : ctx.t('summary.vote_dynamic', { percent: vote.activeRatioPercent });
const voteForms = (section: VoteSection, prefix: string): SettingsForm[] => {
  const path = (field: string): string => `${section}.${field}`;
  const thread = section === 'threadVote';
  const timing = thread
    ? ([
        ['window', 'voteWindowMinutes', 1, 1440, 'vote_window_minutes_range'],
        ['ban_duration', 'banDurationHours', 1, 168, 'ban_duration_hours_range'],
      ] as const)
    : ([
        ['window', 'voteWindowSeconds', 10, 600, 'vote_window_range'],
        ['duration', 'durationMinutes', 1, 5, 'duration_range'],
      ] as const);
  return [
    {
      id: `${prefix}-threshold`,
      group: 'group.threshold',
      authority: path('threshold'),
      available: (ctx) => canEdit(ctx, path('threshold')),
      summary: (settings, ctx) => voteSummary(settings[section], ctx),
      read: (settings) => ({
        threshold_mode: settings[section].thresholdMode,
        threshold: String(settings[section].threshold),
        ratio: String(settings[section].activeRatioPercent),
      }),
      fields: (values, ctx) => [
        radio(
          'threshold_mode',
          ctx.t('parameter.thresholdMode'),
          VOTE_THRESHOLD_MODES.map((value) => ({ value, label: ctx.t(`threshold_mode.${value}`) })),
          raw(values, 'threshold_mode'),
          ctx.t('field.threshold_mode_hint'),
        ),
        textField(
          'threshold',
          ctx.t('parameter.threshold'),
          raw(values, 'threshold'),
          ctx.t('threshold_range'),
        ),
        textField(
          'ratio',
          ctx.t('parameter.activeRatioPercent'),
          raw(values, 'ratio'),
          ctx.t('active_ratio_range'),
        ),
      ],
      apply: (draft, values, ctx) => {
        draft[section].thresholdMode = oneOf(values, 'threshold_mode', VOTE_THRESHOLD_MODES);
        draft[section].threshold = numberOf(values, 'threshold', {
          min: 2,
          max: 50,
          integer: true,
          label: ctx.t('parameter.threshold'),
          hint: ctx.t('threshold_range'),
        });
        draft[section].activeRatioPercent = numberOf(values, 'ratio', {
          min: 1,
          max: 100,
          integer: true,
          label: ctx.t('parameter.activeRatioPercent'),
          hint: ctx.t('active_ratio_range'),
        });
      },
    },
    {
      id: `${prefix}-timing`,
      group: 'group.timing',
      authority: path(timing[0][1]),
      available: (ctx) => canEdit(ctx, path(timing[0][1])),
      summary: (settings, ctx) =>
        thread
          ? [
              ctx.t('summary.window_minutes', { minutes: settings.threadVote.voteWindowMinutes }),
              ctx.t('summary.ban_hours', { hours: settings.threadVote.banDurationHours }),
            ].join(ctx.t('summary.separator'))
          : [
              ctx.t('summary.window_seconds', {
                seconds: settings.moderationVote.voteWindowSeconds,
              }),
              ctx.t('summary.timeout', { minutes: settings.moderationVote.durationMinutes }),
            ].join(ctx.t('summary.separator')),
      read: (settings) =>
        Object.fromEntries(
          timing.map(([field, key]) => [
            field,
            String((settings[section] as Record<string, unknown>)[key]),
          ]),
        ),
      fields: (values, ctx) =>
        timing.map(([field, key, , , hint]) =>
          textField(field, ctx.t(`parameter.${key}`), raw(values, field), ctx.t(hint)),
        ),
      apply: (draft, values, ctx) => {
        for (const [field, key, min, max, hint] of timing)
          (draft[section] as Record<string, unknown>)[key] = numberOf(values, field, {
            min,
            max,
            integer: true,
            label: ctx.t(`parameter.${key}`),
            hint: ctx.t(hint),
          });
      },
    },
    {
      id: `${prefix}-roles`,
      group: 'group.voter_roles',
      authority: path('voterRoleIds'),
      available: (ctx) => canEdit(ctx, path('voterRoleIds')),
      summary: (settings, ctx) =>
        settings[section].voterRoleIds.length
          ? list(
              settings[section].voterRoleIds.map((id) => roleLabel(ctx, id)),
              ctx,
            )
          : ctx.t('summary.voters_all'),
      read: (settings) => ({ voter_roles: [...settings[section].voterRoleIds] }),
      fields: (values, ctx) => [
        roleField(
          'voter_roles',
          ctx.t('parameter.voterRoleIds'),
          ids(values, 'voter_roles'),
          ctx,
          25,
          ctx.t('voter_roles_hint'),
        ),
      ],
      apply: (draft, values) => {
        draft[section].voterRoleIds = listOf(values, 'voter_roles');
      },
      roles: [{ field: 'voter_roles', editor: false }],
    },
  ];
};

const announcementForms: SettingsForm[] = [
  {
    id: 'announcements-roles',
    group: 'group.publisher_roles',
    authority: 'announcements.publisherRoleIds',
    available: (ctx) =>
      ctx.capabilities.features.announcements && canEdit(ctx, 'announcements.publisherRoleIds'),
    summary: (settings, ctx) =>
      settings.announcements.publisherRoleIds.length
        ? ctx.t('summary.publishers', {
            roles: list(
              settings.announcements.publisherRoleIds.map((id) => roleLabel(ctx, id)),
              ctx,
            ),
          })
        : ctx.t('summary.publishers_managers'),
    read: (settings) => ({ publisher_roles: [...settings.announcements.publisherRoleIds] }),
    fields: (values, ctx) => [
      roleField(
        'publisher_roles',
        ctx.t('parameter.publisherRoleIds'),
        ids(values, 'publisher_roles'),
        ctx,
        25,
        ctx.t('publisher_roles_hint'),
      ),
    ],
    apply: (draft, values) => {
      draft.announcements.publisherRoleIds = listOf(values, 'publisher_roles');
    },
    roles: [{ field: 'publisher_roles', editor: false }],
  },
];

/** Thread claim reviewers; any listed member or holder of a listed role reviews. */
const threadManagementForms: SettingsForm[] = [
  {
    id: 'thread_management-reviewers',
    group: 'group.claim_reviewers',
    authority: 'threadManagement.claimReviewerUserIds',
    available: (ctx) =>
      ctx.capabilities.features.thread_management &&
      canEdit(
        ctx,
        'threadManagement.claimReviewerUserIds',
        'threadManagement.claimReviewerRoleIds',
      ),
    summary: (settings, ctx) => {
      const { claimReviewerUserIds: users, claimReviewerRoleIds: roles } =
        settings.threadManagement;
      return users.length || roles.length
        ? ctx.t('summary.claim_reviewers', {
            reviewers: list(
              [...users.map((id) => userLabel(ctx, id)), ...roles.map((id) => roleLabel(ctx, id))],
              ctx,
            ),
          })
        : ctx.t('summary.claim_reviewers_managers');
    },
    read: (settings) => ({
      reviewer_users: [...settings.threadManagement.claimReviewerUserIds],
      reviewer_roles: [...settings.threadManagement.claimReviewerRoleIds],
    }),
    fields: (values, ctx) => [
      userField(
        'reviewer_users',
        ctx.t('field.reviewer_users'),
        ids(values, 'reviewer_users'),
        ctx,
        25,
        ctx.t('claim_reviewer_users_hint'),
      ),
      roleField(
        'reviewer_roles',
        ctx.t('field.reviewer_roles'),
        ids(values, 'reviewer_roles'),
        ctx,
        25,
        ctx.t('claim_reviewer_roles_hint'),
      ),
    ],
    apply: (draft, values) => {
      draft.threadManagement.claimReviewerUserIds = listOf(values, 'reviewer_users');
      draft.threadManagement.claimReviewerRoleIds = listOf(values, 'reviewer_roles');
    },
    roles: [{ field: 'reviewer_roles', editor: false }],
    users: ['reviewer_users'],
  },
];

const EARTHQUAKE_KINDS = [
  ['alerts', 'alertsEnabled'],
  ['reports', 'reportsEnabled'],
] as const;
const earthquakeForms: SettingsForm[] = [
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
const serverForms: SettingsForm[] = [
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

const FORMS: ReadonlyMap<string, SettingsForm> = new Map(
  [
    ...FEATURES.map(scopeForm),
    ...autoReplyForms,
    ...socialForms,
    ...entertainmentForms,
    ...voteForms('moderationVote', 'moderation'),
    ...voteForms('threadVote', 'thread_vote'),
    ...announcementForms,
    ...threadManagementForms,
    ...earthquakeForms,
    ...serverForms,
  ].map((form) => [form.id, form]),
);

/** The form with `id`, or `undefined` for an unknown or forged identifier. */
export const settingsForm = (id: string): SettingsForm | undefined => FORMS.get(id);
