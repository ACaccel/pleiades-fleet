/** The `/help` automatic features: a short line each for the overview, and their full page. */
import { ContainerBuilder } from 'discord.js';

import { bindTranslator, type BoundTranslate, type Translator } from '../../../core/i18n';
import { EMBED_COLORS } from '../../../infra/discord/presentation-colors';
import { statusMark } from '../../../infra/discord/status-marks';
import { divider, textBlock, type V2TopLevelComponent } from '../../../infra/discord/v2';
import type { Command } from '../command';
import { HELP_FEATURES_VALUE } from './category-menu';
import type { HelpFact, HelpFeatureEntry } from './help-features';
import { truncate } from './help-presentation';
import { visibleCommands, withMenu, type HelpViewer } from './help-visibility';

/** Longest block one feature takes on its page; five features stay under the text limit. */
const FEATURE_BLOCK_MAX = 760;

const factLine = (fact: HelpFact, t: BoundTranslate): string =>
  `• ${t(fact.key, {
    ...fact.params,
    ...(fact.providers === undefined
      ? {}
      : {
          providers: fact.providers
            .map((name) => t(`replies:settings.provider.${name}`))
            .join(t('replies:help.list_separator')),
        }),
  })}`;

/** One overview line: name, summary, and the off marker managers see. */
export const featureLine = (entry: HelpFeatureEntry, t: BoundTranslate): string =>
  [
    `**${t(`replies:help.features.${entry.feature}.name`)}**`,
    t(`replies:help.features.${entry.feature}.summary`),
    ...(entry.enabled ? [] : [`· ${statusMark('off')} ${t('replies:help.feature_off')}`]),
  ].join(' ');

const featureBlock = (entry: HelpFeatureEntry, t: BoundTranslate): string =>
  truncate(
    [
      `### ${t(`replies:help.features.${entry.feature}.name`)}`,
      t(`replies:help.features.${entry.feature}.details`),
      ...entry.facts.map((fact) => factLine(fact, t)),
      ...(entry.scoped ? [`-# ${t('replies:help.feature_scoped')}`] : []),
      ...(entry.enabled ? [] : [`-# ${t('replies:help.feature_off_hint')}`]),
    ].join('\n'),
    FEATURE_BLOCK_MAX,
  );

/** Every automatic feature the viewer can read about, with how it behaves in this server. */
export const buildFeaturesPage = (
  handlers: ReadonlyMap<string, Command>,
  translator: Translator,
  viewer: HelpViewer,
): V2TopLevelComponent[] => {
  const t = bindTranslator(translator);
  const features = viewer.features ?? [];
  const container = new ContainerBuilder()
    .setAccentColor(EMBED_COLORS.info)
    .addTextDisplayComponents(
      textBlock(`## ${t('replies:help.features_title')}`, `-# ${t('replies:help.features_hint')}`),
    );
  if (features.length === 0) {
    container
      .addSeparatorComponents(divider())
      .addTextDisplayComponents(textBlock(t('replies:help.features_empty')));
  }
  for (const entry of features) {
    container
      .addSeparatorComponents(divider())
      .addTextDisplayComponents(textBlock(featureBlock(entry, t)));
  }
  return [withMenu(container, visibleCommands(handlers, viewer), t, HELP_FEATURES_VALUE, viewer)];
};
