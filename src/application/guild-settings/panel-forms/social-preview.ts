/** Social preview providers and display. */
import { canEdit } from '../panel-context';
import { listOf, multiSelect, numberOf, oneOf, radio, textField } from '../panel-fields';
import { ids, list, onOff, raw, type SettingsForm } from './common';

const STRATEGIES = ['leave', 'suppress', 'delete'] as const;
export const socialForms = (): SettingsForm[] => [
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
