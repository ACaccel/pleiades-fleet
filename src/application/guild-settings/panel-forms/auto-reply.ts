/** Auto-reply behaviours and rate. */
import { canEdit } from '../panel-context';
import { checkboxes, listOf, numberOf, textField } from '../panel-fields';
import { ids, percent, raw, type SettingsForm } from './common';

const BEHAVIORS = ['keywords', 'random', 'dice', 'reactions'] as const;
export const autoReplyForms = (): SettingsForm[] => [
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
