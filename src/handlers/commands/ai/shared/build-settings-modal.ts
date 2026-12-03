import {
  LabelBuilder,
  ModalBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  TextInputBuilder,
  TextInputStyle,
} from 'discord.js';
import type { BaseBot } from '@bot';

import type { LLMProviderName } from '../../../../infra/llm';
import { encodeId } from '../../../../infra/discord/custom-id';

import type { UserApiDoc } from './provider-choices';

/** Modal custom ID prefix; the provider rides in the second segment. */
export const AI_SETTINGS_MODAL = 'ai_settings';

/**
 * Build the AI-settings modal as a Discord ModalBuilder. The helper
 * depends on Discord builder types — it is intentionally not pure —
 * but it pulls a 60+ line block out of the handler so index.ts can
 * stay under the 150-line cap.
 */
export const buildSettingsModal = (
  provider: LLMProviderName,
  current: UserApiDoc,
  modelOptions: ReadonlyArray<string>,
  translator: BaseBot['translator'],
): ModalBuilder => {
  const t = (key: string, params?: Record<string, string | number>): string =>
    translator.t(key, params);

  const modelSelect = new StringSelectMenuBuilder()
    .setCustomId('model')
    .setPlaceholder(t('replies:ai_settings.select_model_placeholder'))
    .addOptions(
      modelOptions.map((m) =>
        new StringSelectMenuOptionBuilder()
          .setLabel(m)
          .setValue(m)
          .setDefault(m === current.model),
      ),
    );

  const webSearchSelect = new StringSelectMenuBuilder()
    .setCustomId('web_search')
    .setPlaceholder(t('replies:ai_settings.web_search_placeholder'))
    .addOptions(
      new StringSelectMenuOptionBuilder()
        .setLabel(t('replies:ai_settings.toggle_on'))
        .setValue('on')
        .setDefault(current.web_search),
      new StringSelectMenuOptionBuilder()
        .setLabel(t('replies:ai_settings.toggle_off'))
        .setValue('off')
        .setDefault(!current.web_search),
    );

  const temperatureInput = new TextInputBuilder()
    .setCustomId('temperature')
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setValue(current.temperature.toString())
    .setPlaceholder(t('replies:ai_settings.temperature_placeholder'));

  const systemPromptInput = new TextInputBuilder()
    .setCustomId('system_prompt')
    .setStyle(TextInputStyle.Paragraph)
    .setRequired(false)
    .setMaxLength(4000)
    .setValue(current.system_prompt ?? '')
    .setPlaceholder(t('replies:ai_settings.system_prompt_placeholder'));

  // Claude models and OpenAI's reasoning models reject the value, so the
  // provider drops it for them; the model is chosen in this same form.
  const temperatureLabel = new LabelBuilder()
    .setLabel(t('replies:ai_settings.label_temperature'))
    .setTextInputComponent(temperatureInput);
  if (provider === 'anthropic') {
    temperatureLabel.setDescription(t('replies:ai_settings.temperature_anthropic_hint'));
  } else if (provider === 'openai') {
    temperatureLabel.setDescription(t('replies:ai_settings.temperature_openai_hint'));
  }

  return new ModalBuilder()
    .setCustomId(encodeId(AI_SETTINGS_MODAL, provider))
    .setTitle(t('replies:ai_settings.modal_title', { provider }))
    .setLabelComponents(
      new LabelBuilder()
        .setLabel(t('replies:ai_settings.label_model'))
        .setStringSelectMenuComponent(modelSelect),
      temperatureLabel,
      new LabelBuilder()
        .setLabel(t('replies:ai_settings.label_web_search'))
        .setStringSelectMenuComponent(webSearchSelect),
      new LabelBuilder()
        .setLabel(t('replies:ai_settings.label_system_prompt'))
        .setTextInputComponent(systemPromptInput),
    );
};
