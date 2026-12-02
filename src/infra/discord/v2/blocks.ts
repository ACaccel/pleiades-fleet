/**
 * Small Components V2 building blocks shared by panels and cards.
 */
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  MessageFlags,
  SectionBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  TextDisplayBuilder,
  type MessageMentionOptions,
} from 'discord.js';

import { EMBED_COLORS } from '../presentation-colors';

/** States a notice communicates; each maps to a presentation colour. */
export type NoticeTone = 'success' | 'warning' | 'error' | 'info';

const TONE_COLORS: Readonly<Record<NoticeTone, number>> = {
  success: EMBED_COLORS.success,
  warning: EMBED_COLORS.warning,
  error: EMBED_COLORS.error,
  info: EMBED_COLORS.info,
};

/** A text display holding `lines` joined by newlines. */
export const textBlock = (...lines: readonly string[]): TextDisplayBuilder =>
  new TextDisplayBuilder().setContent(lines.join('\n'));

/** A divider line between groups of a container. */
export const divider = (): SeparatorBuilder =>
  new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small);

/**
 * A section whose text sits beside `button`. Discord allows one to three
 * text displays per section; each entry of `text` becomes one.
 */
export const sectionWithButton = (
  text: string | readonly [string, ...string[]],
  button: ButtonBuilder,
): SectionBuilder =>
  new SectionBuilder()
    .addTextDisplayComponents(
      ...(typeof text === 'string' ? [text] : text).slice(0, 3).map((line) => textBlock(line)),
    )
    .setButtonAccessory(button);

/** A plain action button; `primary` marks the one the reader should press next. */
export const actionButton = (
  customId: string,
  label: string,
  style: ButtonStyle = ButtonStyle.Secondary,
  disabled = false,
): ButtonBuilder =>
  new ButtonBuilder().setCustomId(customId).setLabel(label).setStyle(style).setDisabled(disabled);

/**
 * A container that reports an outcome. With `action`, the text sits in a
 * section with that button beside it (for example "Undo" or "Fill in
 * again"); without, it is a plain text display.
 */
export const noticeContainer = (
  tone: NoticeTone,
  text: string,
  action?: ButtonBuilder,
): ContainerBuilder => {
  const container = new ContainerBuilder().setAccentColor(TONE_COLORS[tone]);
  return action
    ? container.addSectionComponents(sectionWithButton(text, action))
    : container.addTextDisplayComponents(textBlock(text));
};

/** A row of buttons, as Discord allows at most five per row. */
export const buttonRow = (...buttons: readonly ButtonBuilder[]): ActionRowBuilder<ButtonBuilder> =>
  new ActionRowBuilder<ButtonBuilder>().addComponents(...buttons.slice(0, 5));

/** Mentions in a V2 text display notify, so every V2 payload names its audience. */
const NO_MENTIONS: MessageMentionOptions = { parse: [] };

/** Top-level component types a V2 message holds. */
export type V2TopLevelComponent =
  | ContainerBuilder
  | TextDisplayBuilder
  | SectionBuilder
  | SeparatorBuilder
  | ActionRowBuilder<ButtonBuilder>;

/** A new V2 message for `reply` or `followUp`. */
export const v2Message = (
  components: readonly V2TopLevelComponent[],
  allowedMentions: MessageMentionOptions = NO_MENTIONS,
): {
  components: V2TopLevelComponent[];
  flags: MessageFlags.IsComponentsV2;
  allowedMentions: MessageMentionOptions;
} => ({ components: [...components], flags: MessageFlags.IsComponentsV2, allowedMentions });

/**
 * A V2 body for `update` or `editReply`. Clearing `content` and `embeds`
 * converts a legacy message in place; a V2 message rejects either field
 * with a value.
 */
export const v2Edit = (
  components: readonly V2TopLevelComponent[],
  allowedMentions: MessageMentionOptions = NO_MENTIONS,
): {
  content: '';
  embeds: [];
  components: V2TopLevelComponent[];
  flags: MessageFlags.IsComponentsV2;
  allowedMentions: MessageMentionOptions;
} => ({ content: '', embeds: [], ...v2Message(components, allowedMentions) });
