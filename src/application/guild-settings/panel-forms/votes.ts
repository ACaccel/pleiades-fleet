/** Moderation and thread vote thresholds, timing and voter roles. */
import { VOTE_THRESHOLD_MODES, type GuildSettings } from '../../../core/guild-settings';
import { canEdit, roleLabel, type PanelContext } from '../panel-context';
import { listOf, numberOf, oneOf, radio, roleField, textField } from '../panel-fields';
import { ids, list, raw, type SettingsForm } from './common';

type VoteSection = 'moderationVote' | 'threadVote';
const voteSummary = (vote: GuildSettings[VoteSection], ctx: PanelContext): string =>
  vote.thresholdMode === 'fixed'
    ? ctx.t('summary.vote_fixed', { count: vote.threshold })
    : ctx.t('summary.vote_dynamic', { percent: vote.activeRatioPercent });
export const voteForms = (section: VoteSection, prefix: string): SettingsForm[] => {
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
