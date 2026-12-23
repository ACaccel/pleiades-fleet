import { describe, expect, it } from 'vitest';
import { bindTranslator } from '../../../../../src/core/i18n';
import {
  buildFeedKeywordModal,
  renderFeedPanel,
} from '../../../../../src/handlers/feed-shared/panel/view';
import { expectV2Edit } from '../../../../helpers/v2-edit';
import { buildPanel, panelComponents, panelTexts } from './helpers';

describe('platform-specific feed editor', () => {
  it.each([
    ['x', ['media']],
    ['bahamut', ['media']],
    ['youtube', []],
  ] as const)('shows only relevant controls for %s', (platformId, controls) => {
    const { bot, session } = buildPanel({ platformId });
    const rendered = renderFeedPanel(session, bindTranslator(bot.translator));
    expectV2Edit(rendered);
    const components = panelComponents(rendered);
    // The keyword button sits beside the filter text, ahead of the menu.
    expect(components.map((component) => component.custom_id?.split('|')[2])).toEqual([
      'keyword',
      ...controls,
      'save',
      'cancel',
    ]);
    expect(panelTexts(rendered).join('\n')).toContain('replies:feed.panel.save_notice');
    expect(rendered.allowedMentions).toEqual({ parse: [] });
  });

  it('explicitly identifies a shared filter for batches', () => {
    const { bot, session } = buildPanel({ draft: { accounts: ['alpha', 'beta'] } });
    expect(
      panelTexts(renderFeedPanel(session, bindTranslator(bot.translator))).join('\n'),
    ).toContain('replies:feed.panel.batch_notice');
  });

  it('preloads the keyword and allows an empty modal submission', () => {
    const { bot, session } = buildPanel({
      draft: { filter: { media: 'any', keyword: 'live OR album' } },
    });
    const modal = buildFeedKeywordModal(session, 'nonce', bindTranslator(bot.translator)).toJSON();
    const label = modal.components[0];
    const field = label && 'component' in label ? label.component : undefined;
    expect(label).toMatchObject({ label: 'replies:feed.panel.keyword_label' });
    expect(field).toMatchObject({
      custom_id: 'keyword',
      value: 'live OR album',
      required: false,
      max_length: 100,
    });
    expect(modal.custom_id).toContain('|keyword_submit|nonce');
  });
});
