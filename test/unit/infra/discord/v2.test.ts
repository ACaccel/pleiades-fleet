import { describe, expect, it, vi } from 'vitest';
import {
  ButtonStyle,
  ComponentType,
  ContainerBuilder,
  DiscordAPIError,
  MessageFlags,
  type APIButtonComponentWithCustomId,
} from 'discord.js';
import {
  V2_MAX_COMPONENTS,
  V2_MAX_TEXT_LENGTH,
  actionButton,
  buttonRow,
  countV2Components,
  divider,
  isComponentsV2Message,
  isLegacyFieldsOnV2Error,
  joinWithinLimit,
  noticeContainer,
  pageBounds,
  pageControls,
  pageWindow,
  sectionWithButton,
  sendFailureText,
  takeWithinBudget,
  textBlock,
  v2Edit,
  v2Message,
  v2TextLength,
  type FailureTarget,
  type NoticeTone,
  type V2TopLevelComponent,
} from '../../../../src/infra/discord/v2';
import { EMBED_COLORS } from '../../../../src/infra/discord/presentation-colors';

const legacyFieldsError = (): DiscordAPIError =>
  new DiscordAPIError(
    {
      code: 50035,
      message: 'Invalid Form Body',
      errors: {
        content: {
          _errors: [
            {
              code: 'MESSAGE_CANNOT_USE_LEGACY_FIELDS_WITH_COMPONENTS_V2',
              message: 'The content field cannot be used when using MessageFlags.IS_COMPONENTS_V2',
            },
          ],
        },
      },
    },
    50035,
    400,
    'PATCH',
    '/webhooks/1/token/messages/@original',
    { files: undefined, body: {} },
  );

const target = (overrides: Partial<FailureTarget> = {}) => ({
  deferred: false,
  replied: false,
  reply: vi.fn().mockResolvedValue(undefined),
  editReply: vi.fn().mockResolvedValue(undefined),
  followUp: vi.fn().mockResolvedValue(undefined),
  ...overrides,
});
const v2Flags = { has: (flag: MessageFlags) => flag === MessageFlags.IsComponentsV2 };

describe('Components V2 limits', () => {
  it('counts nested components and text across containers and sections', () => {
    const container = new ContainerBuilder()
      .addTextDisplayComponents(textBlock('## Title', 'line'))
      .addSeparatorComponents(divider())
      .addSectionComponents(sectionWithButton('abc', actionButton('id', 'Go')))
      .addActionRowComponents(buttonRow(actionButton('a', 'A'), actionButton('b', 'B')));
    // container, text, separator, section, section text, accessory, row, two buttons
    expect(countV2Components([container])).toBe(9);
    expect(v2TextLength([container, textBlock('xy')])).toBe('## Title\nline'.length + 3 + 2);
    expect(V2_MAX_COMPONENTS).toBe(40);
    expect(V2_MAX_TEXT_LENGTH).toBe(4000);
  });
  it('joins whole lines within the limit and reports the rest', () => {
    const lines = ['aaaa', 'bbbb', 'cccc', 'dddd'];
    const more = (count: number) => `+${count}`;
    expect(joinWithinLimit(lines, { maxLength: 100, more })).toBe(lines.join('\n'));
    expect(joinWithinLimit(lines, { maxLength: 12, more })).toBe('aaaa\nbbbb\n+2');
    expect(joinWithinLimit(lines, { maxLength: 4, more, separator: ', ' })).toBe('+4');
    expect(joinWithinLimit(['x'.repeat(50)], { maxLength: 1, more })).toBe('');
  });
  it('keeps items within a component budget', () => {
    expect(takeWithinBudget([1, 2, 3, 4], 7, () => 3)).toEqual({ shown: [1, 2], hidden: 2 });
    expect(takeWithinBudget([1], 0, () => 3)).toEqual({ shown: [], hidden: 1 });
  });
});

describe('Components V2 blocks', () => {
  const tones: readonly (readonly [NoticeTone, number])[] = [
    ['success', EMBED_COLORS.success],
    ['warning', EMBED_COLORS.warning],
    ['error', EMBED_COLORS.error],
    ['info', EMBED_COLORS.info],
  ];
  it.each(tones)('colours a %s notice by its state', (tone, colour) => {
    const json = noticeContainer(tone, 'Done').toJSON();
    expect(json.accent_color).toBe(colour);
    expect(json.components).toEqual([
      expect.objectContaining({ type: ComponentType.TextDisplay, content: 'Done' }),
    ]);
  });
  it('puts an action button beside the notice text', () => {
    const json = noticeContainer('success', 'Saved', actionButton('undo', 'Undo')).toJSON();
    expect(json.components[0]).toMatchObject({
      type: ComponentType.Section,
      components: [{ content: 'Saved' }],
      accessory: { custom_id: 'undo', label: 'Undo', style: ButtonStyle.Secondary },
    });
  });
  it('bounds sections to three text displays and rows to five buttons', () => {
    const section = sectionWithButton(['a', 'b', 'c', 'd'], actionButton('x', 'X')).toJSON();
    expect(section.components).toHaveLength(3);
    const row = buttonRow(
      ...Array.from({ length: 7 }, (_, index) => actionButton(String(index), String(index))),
    ).toJSON();
    expect(row.components).toHaveLength(5);
  });
  it('builds new and edited V2 payloads that never ping', () => {
    const body: V2TopLevelComponent[] = [noticeContainer('info', 'x'), buttonRow()];
    expect(v2Message(body).components).toHaveLength(2);
    expect(v2Message([textBlock('x')])).toMatchObject({
      flags: MessageFlags.IsComponentsV2,
      allowedMentions: { parse: [] },
    });
    expect(v2Message([textBlock('x')])).not.toHaveProperty('content');
    expect(v2Edit([textBlock('x')])).toMatchObject({
      content: '',
      embeds: [],
      flags: MessageFlags.IsComponentsV2,
    });
  });
});

describe('in-place pagination', () => {
  it('bounds a page of a list paged at its source', () => {
    expect(pageBounds(10, 1, 4)).toEqual({ page: 1, pageCount: 3 });
    expect(pageBounds(10, 7, 4)).toEqual({ page: 2, pageCount: 3 });
    expect(pageBounds(10, -1, 4)).toEqual({ page: 0, pageCount: 3 });
    expect(pageBounds(10, Number.NaN, 4)).toEqual({ page: 0, pageCount: 3 });
    expect(pageBounds(0, 3, 4)).toEqual({ page: 0, pageCount: 1 });
  });
  it('clamps pages and slices items', () => {
    const items = Array.from({ length: 10 }, (_, index) => index);
    expect(pageWindow(items, 1, 4)).toEqual({ items: [4, 5, 6, 7], page: 1, pageCount: 3 });
    expect(pageWindow(items, 99, 4).page).toBe(2);
    expect(pageWindow(items, -3, 4).page).toBe(0);
    expect(pageWindow(items, Number.NaN, 4).page).toBe(0);
    expect(pageWindow([], 0, 4)).toEqual({ items: [], page: 0, pageCount: 1 });
  });
  it('omits controls for one page and disables edges', () => {
    expect(pageControls({ page: 0, pageCount: 1, customId: String })).toBeUndefined();
    const buttons = pageControls({
      page: 0,
      pageCount: 3,
      customId: (page) => `p|${page}`,
    })!.toJSON().components as APIButtonComponentWithCustomId[];
    expect(buttons.map((button) => [button.custom_id, button.disabled])).toEqual([
      ['p|0', true],
      ['p|-1', true],
      ['p|1', false],
    ]);
    expect(buttons[1]?.label).toBe('1 / 3');
    const last = pageControls({ page: 2, pageCount: 3, customId: (page) => `p|${page}` })!.toJSON()
      .components as APIButtonComponentWithCustomId[];
    expect(last.map((button) => [button.custom_id, button.disabled])).toEqual([
      ['p|1', false],
      ['p|-1', true],
      ['p|2', true],
    ]);
  });
  it('leaves the counter out on request', () => {
    const buttons = pageControls({
      page: 1,
      pageCount: 3,
      customId: (page) => `p|${page}`,
      previousLabel: 'Previous',
      nextLabel: 'Next',
      counter: false,
    })!.toJSON().components as APIButtonComponentWithCustomId[];
    expect(buttons.map((button) => [button.label, button.custom_id, button.disabled])).toEqual([
      ['Previous', 'p|0', false],
      ['Next', 'p|2', false],
    ]);
  });
});

describe('V2-safe failure text', () => {
  it('detects V2 messages and the legacy-field rejection', () => {
    expect(isComponentsV2Message({ flags: v2Flags })).toBe(true);
    expect(isComponentsV2Message({ flags: { has: () => false } })).toBe(false);
    expect(isComponentsV2Message(undefined)).toBe(false);
    expect(isLegacyFieldsOnV2Error(legacyFieldsError())).toBe(true);
    expect(isLegacyFieldsOnV2Error(new Error('COMPONENTS_V2'))).toBe(false);
  });
  it('replies privately before acknowledgement', async () => {
    const interaction = target();
    await sendFailureText(interaction, 'failed');
    expect(interaction.reply).toHaveBeenCalledWith({
      content: 'failed',
      flags: MessageFlags.Ephemeral,
    });
  });
  it('follows up instead of editing a V2 message it updated', async () => {
    const interaction = target({ deferred: true, ephemeral: null, message: { flags: v2Flags } });
    await sendFailureText(interaction, 'failed');
    expect(interaction.editReply).not.toHaveBeenCalled();
    expect(interaction.followUp).toHaveBeenCalledWith({
      content: 'failed',
      flags: MessageFlags.Ephemeral,
    });
  });
  it('edits its own deferred reply even when the button sat on a V2 message', async () => {
    const interaction = target({ deferred: true, ephemeral: true, message: { flags: v2Flags } });
    await sendFailureText(interaction, 'failed');
    expect(interaction.editReply).toHaveBeenCalledWith({ content: 'failed' });
  });
  it('falls back to a follow-up when the edited reply turned out to be V2', async () => {
    const interaction = target({
      deferred: true,
      editReply: vi.fn().mockRejectedValue(legacyFieldsError()),
    });
    await sendFailureText(interaction, 'failed');
    expect(interaction.followUp).toHaveBeenCalledWith({
      content: 'failed',
      flags: MessageFlags.Ephemeral,
    });
  });
  it('rethrows unrelated edit failures', async () => {
    const interaction = target({
      replied: true,
      editReply: vi.fn().mockRejectedValue(new Error('network')),
    });
    await expect(sendFailureText(interaction, 'failed')).rejects.toThrow('network');
    expect(interaction.followUp).not.toHaveBeenCalled();
  });
});
