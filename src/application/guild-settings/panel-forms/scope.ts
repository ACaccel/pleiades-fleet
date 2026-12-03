/** The channel scope form every governed feature has. */
import { GuildSettingsError, type GuildFeature } from '../../../core/guild-settings';
import { canEdit, channelLabel } from '../panel-context';
import { channelField, listOf, oneOf, radio } from '../panel-fields';
import { FEATURE_DESTINATIONS, ids, onOff, raw, scopeSummary, type SettingsForm } from './common';

export const scopeForm = (feature: GuildFeature): SettingsForm => {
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
