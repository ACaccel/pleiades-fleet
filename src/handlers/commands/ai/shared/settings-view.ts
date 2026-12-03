/**
 * One member's AI settings as a Components V2 container, shared by
 * `/ai status`, the `/ai settings` form result and the full-prompt button.
 */
import { AttachmentBuilder, ButtonStyle, ContainerBuilder, FileBuilder } from 'discord.js';

import type { BoundTranslate } from '../../../../core/i18n';
import { EMBED_COLORS } from '../../../../infra/discord/presentation-colors';
import {
  V2_MAX_TEXT_LENGTH,
  actionButton,
  divider,
  sectionWithButton,
  textBlock,
  v2Message,
} from '../../../../infra/discord/v2';
import { modelHonorsTemperature } from '../../../../infra/llm';

/** The settings a member chose, as stored. */
export interface AiSettingsShown {
  readonly provider: string;
  readonly model: string;
  readonly temperature: number;
  readonly web_search: boolean;
  readonly system_prompt?: string | null;
}

/** The prompt is previewed up to this many characters, with a button for the rest. */
const AI_PROMPT_PREVIEW_LIMIT = 1000;

const AI_PROMPT_BUTTON_ID = 'ai_prompt';
/** `ai_prompt|<userId>`: shows that member's full system prompt to that member. */
export const encodeAiPromptCustomId = (userId: string): string =>
  `${AI_PROMPT_BUTTON_ID}|${userId}`;
const PROMPT_ID = /^ai_prompt\|(\d{1,20})$/u;
export const decodeAiPromptCustomId = (customId: string): string | undefined =>
  PROMPT_ID.exec(customId)?.[1];

/** Keeps the stored prompt from closing the code block it is shown in. */
const promptBlock = (prompt: string): string => `\`\`\`\n${prompt.replace(/```/g, '`​``')}\n\`\`\``;

/**
 * The settings container. A prompt longer than {@link AI_PROMPT_PREVIEW_LIMIT}
 * shows its opening with **Show full prompt** beside the length, instead of
 * being cut without notice.
 */
export const aiSettingsContainer = (
  t: BoundTranslate,
  settings: AiSettingsShown,
  options: {
    readonly heading: string;
    readonly userId: string;
    readonly fallback?: { readonly provider: string; readonly model: string };
  },
): ContainerBuilder => {
  const prompt = settings.system_prompt ?? '';
  // The note follows the model that answers, which is the fallback when set.
  const effective = options.fallback ?? settings;
  const container = new ContainerBuilder()
    .setAccentColor(options.fallback === undefined ? EMBED_COLORS.info : EMBED_COLORS.warning)
    .addTextDisplayComponents(textBlock(`## ${options.heading}`))
    .addSeparatorComponents(divider())
    .addTextDisplayComponents(
      textBlock(
        `**Provider:** \`${settings.provider}\``,
        `**Model:** \`${settings.model}\``,
        ...(options.fallback === undefined
          ? []
          : [`-# ${t('replies:ai_status.model_fallback', options.fallback)}`]),
      ),
    )
    .addSeparatorComponents(divider())
    .addTextDisplayComponents(
      textBlock(
        `**Temperature:** \`${settings.temperature}\``,
        ...(modelHonorsTemperature(effective.provider, effective.model)
          ? []
          : [`-# ${t('replies:ai_status.temperature_ignored')}`]),
        t('replies:ai_status.web_search_status', {
          value: t(
            settings.web_search
              ? 'replies:ai_settings.toggle_on'
              : 'replies:ai_settings.toggle_off',
          ),
        }),
      ),
    )
    .addSeparatorComponents(divider())
    .addTextDisplayComponents(textBlock('**System Prompt:**'));
  if (prompt.length === 0)
    return container.addTextDisplayComponents(
      textBlock(t('replies:ai_status.system_prompt_not_set')),
    );
  if (prompt.length <= AI_PROMPT_PREVIEW_LIMIT)
    return container.addTextDisplayComponents(textBlock(promptBlock(prompt)));
  return container
    .addTextDisplayComponents(
      textBlock(promptBlock(`${prompt.slice(0, AI_PROMPT_PREVIEW_LIMIT)}…`)),
    )
    .addSectionComponents(
      sectionWithButton(
        `-# ${t('replies:ai_status.system_prompt_truncated', {
          shown: AI_PROMPT_PREVIEW_LIMIT,
          length: prompt.length,
        })}`,
        actionButton(
          encodeAiPromptCustomId(options.userId),
          t('replies:ai_status.show_full_prompt'),
          ButtonStyle.Secondary,
        ),
      ),
    );
};

/** Leaves room for the heading inside the V2 text limit. */
const FULL_PROMPT_INLINE_LIMIT = V2_MAX_TEXT_LENGTH - 200;
const PROMPT_FILE = 'system-prompt.txt';

/**
 * The whole prompt in a private message: inline when it fits the V2 text limit,
 * otherwise as a text file shown in the container.
 */
export const aiFullPromptMessage = (
  t: BoundTranslate,
  prompt: string,
): ReturnType<typeof v2Message> & { files: AttachmentBuilder[] } => {
  const container = new ContainerBuilder()
    .setAccentColor(EMBED_COLORS.info)
    .addTextDisplayComponents(textBlock(`## ${t('replies:ai_status.full_prompt_title')}`));
  if (prompt.length === 0) {
    container.addTextDisplayComponents(textBlock(t('replies:ai_status.system_prompt_not_set')));
    return { ...v2Message([container]), files: [] };
  }
  const inline = promptBlock(prompt);
  if (inline.length <= FULL_PROMPT_INLINE_LIMIT) {
    container.addTextDisplayComponents(textBlock(inline));
    return { ...v2Message([container]), files: [] };
  }
  container
    .addTextDisplayComponents(textBlock(t('replies:ai_status.full_prompt_attached')))
    .addFileComponents(new FileBuilder().setURL(`attachment://${PROMPT_FILE}`));
  return {
    ...v2Message([container]),
    files: [new AttachmentBuilder(Buffer.from(prompt, 'utf8'), { name: PROMPT_FILE })],
  };
};
