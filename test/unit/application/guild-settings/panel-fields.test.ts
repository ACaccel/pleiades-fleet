import { ComponentType } from 'discord.js';
import { describe, expect, it } from 'vitest';
import { GuildSettingsError } from '../../../../src/core/guild-settings';
import {
  SettingsInputError,
  channelField,
  checkboxes,
  expectedFieldTypes,
  listOf,
  multiSelect,
  numberOf,
  oneOf,
  radio,
  readSubmission,
  roleField,
  textField,
  textOf,
  userField,
} from '../../../../src/application/guild-settings/panel-fields';
import type { SettingsFormValues } from '../../../../src/application/guild-settings/session';
import { PANEL_IDS, panelContext, submission } from '../../../fixtures/settings-panel';

const choices = [
  { value: 'a', label: 'A' },
  { value: 'b', label: 'B' },
];
const description = (builder: { toJSON(): { description?: string } }): string | undefined =>
  builder.toJSON().description;

describe('field builders', () => {
  const ctx = panelContext();

  it('add a description only when one is given', () => {
    expect(description(radio('r', 'Label', choices, 'a'))).toBeUndefined();
    expect(description(radio('r', 'Label', choices, 'a', 'Hint'))).toBe('Hint');
    expect(description(checkboxes('c', 'Label', choices, []))).toBeUndefined();
    expect(description(checkboxes('c', 'Label', choices, [], 'Hint'))).toBe('Hint');
    expect(description(channelField('ch', 'Label', [], ctx, true))).toBeUndefined();
    expect(description(channelField('ch', 'Label', [], ctx, true, 'Hint'))).toBe('Hint');
    expect(description(roleField('ro', 'Label', [], ctx, 1))).toBeUndefined();
    expect(description(roleField('ro', 'Label', [], ctx, 1, 'Hint'))).toBe('Hint');
    expect(description(userField('us', 'Label', [], ctx, 1))).toBeUndefined();
    expect(description(userField('us', 'Label', [], ctx, 1, 'Hint'))).toBe('Hint');
  });

  it('preselect only the choices that are selected', () => {
    const group = checkboxes('c', 'Label', choices, ['b']).toJSON().component as {
      options: { value: string; default?: boolean }[];
    };
    expect(group.options.map((option) => [option.value, option.default])).toEqual([
      ['a', false],
      ['b', true],
    ]);
    const select = multiSelect('m', 'Label', choices, ['a']).toJSON().component as {
      options: { value: string; default?: boolean }[];
    };
    expect(select.options.map((option) => option.default)).toEqual([true, false]);
  });

  it('default selectors to what the editor can still see', () => {
    const visible = panelContext({
      visibleChannelIds: new Set([PANEL_IDS.channel]),
      availableRoleIds: new Set([PANEL_IDS.role]),
      memberIds: new Set([PANEL_IDS.member]),
    });
    const defaults = (builder: { toJSON(): { component: unknown } }) =>
      (builder.toJSON().component as { default_values?: { id: string }[] }).default_values?.map(
        (entry) => entry.id,
      );
    expect(
      defaults(
        channelField('ch', 'L', [PANEL_IDS.channel, PANEL_IDS.hiddenChannel], visible, false),
      ),
    ).toEqual([PANEL_IDS.channel]);
    expect(defaults(roleField('ro', 'L', [PANEL_IDS.role, PANEL_IDS.guild], visible, 2))).toEqual([
      PANEL_IDS.role,
    ]);
    expect(defaults(userField('us', 'L', [PANEL_IDS.member, PANEL_IDS.user], visible, 2))).toEqual([
      PANEL_IDS.member,
    ]);
  });

  it('cut a text value to its limit', () => {
    const input = textField('t', 'Label', 'abcdefgh', 'Hint', { maxLength: 4 }).toJSON()
      .component as { value?: string; max_length?: number; required?: boolean };
    expect(input).toMatchObject({ value: 'abcd', max_length: 4, required: true });
    expect(
      textField('t', 'Label', 'x', 'Hint', { required: false }).toJSON().component,
    ).toMatchObject({
      required: false,
      max_length: 24,
    });
  });
});

describe('readSubmission', () => {
  const expected = (...entries: [string, ComponentType][]) => new Map(entries);

  it('fills a missing text or radio field with an empty string and any other with an empty list', () => {
    const values = readSubmission(
      submission({}),
      expected(
        ['text', ComponentType.TextInput],
        ['radio', ComponentType.RadioGroup],
        ['roles', ComponentType.RoleSelect],
      ),
    );
    expect(values).toEqual({ text: '', radio: '', roles: [] });
  });

  it('reads each field by its component type', () => {
    const values = readSubmission(
      submission({
        text: { type: ComponentType.TextInput, value: 'typed' },
        radio: { type: ComponentType.RadioGroup, value: 'on' },
        none: { type: ComponentType.RadioGroup, value: null },
        roles: { type: ComponentType.RoleSelect, values: ['1', '2'] },
      }),
      expected(
        ['text', ComponentType.TextInput],
        ['radio', ComponentType.RadioGroup],
        ['none', ComponentType.RadioGroup],
        ['roles', ComponentType.RoleSelect],
      ),
    );
    expect(values).toEqual({ text: 'typed', radio: 'on', none: '', roles: ['1', '2'] });
  });

  it('reads a single checkbox as a list holding "true" or nothing', () => {
    const types = expected(['agree', ComponentType.Checkbox]);
    const checked = submission({ agree: { type: ComponentType.Checkbox, value: true } });
    const unchecked = submission({ agree: { type: ComponentType.Checkbox, value: false } });
    expect(readSubmission(checked, types)).toEqual({ agree: ['true'] });
    expect(readSubmission(unchecked, types)).toEqual({ agree: [] });
  });

  it('rejects a field of another component type than the form declared', () => {
    expect(() =>
      readSubmission(
        submission({ roles: { type: ComponentType.ChannelSelect, values: ['1'] } }),
        expected(['roles', ComponentType.RoleSelect]),
      ),
    ).toThrow(GuildSettingsError);
  });

  it('knows the component type of every built field', () => {
    const types = expectedFieldTypes([radio('r', 'L', choices, 'a'), textField('t', 'L', '', 'H')]);
    expect(types.get('r')).toBe(ComponentType.RadioGroup);
    expect(types.get('t')).toBe(ComponentType.TextInput);
  });
});

describe('value readers', () => {
  it('oneOf takes a string or a one-element list that is a known choice', () => {
    expect(oneOf({ f: 'a' }, 'f', ['a', 'b'])).toBe('a');
    expect(oneOf({ f: ['b'] }, 'f', ['a', 'b'])).toBe('b');
    const invalid: SettingsFormValues[] = [{}, { f: [] }, { f: ['a', 'b'] }, { f: 'c' }];
    for (const values of invalid)
      expect(() => oneOf(values, 'f', ['a', 'b'])).toThrow(GuildSettingsError);
  });

  it('listOf reads absent, single and repeated values and checks them against the choices', () => {
    expect(listOf({}, 'f')).toEqual([]);
    expect(listOf({ f: 'a' }, 'f')).toEqual(['a']);
    expect(listOf({ f: ['a', 'b'] }, 'f', ['a', 'b', 'c'])).toEqual(['a', 'b']);
    expect(() => listOf({ f: ['a', 'a'] }, 'f')).toThrow(GuildSettingsError);
    expect(() => listOf({ f: ['z'] }, 'f', ['a'])).toThrow(GuildSettingsError);
  });

  it('textOf accepts only text', () => {
    expect(textOf({ f: 'hello' }, 'f')).toBe('hello');
    expect(() => textOf({ f: ['x'] }, 'f')).toThrow(GuildSettingsError);
    expect(() => textOf({}, 'f')).toThrow(GuildSettingsError);
  });

  it('numberOf accepts plain decimals within the range and reports the rest with the typed value', () => {
    const rule = { min: 1, max: 10, integer: true, label: 'Count', hint: '1 to 10' };
    expect(numberOf({ n: ' 7 ' }, 'n', rule)).toBe(7);
    expect(numberOf({ n: '2.5' }, 'n', { ...rule, integer: false })).toBe(2.5);
    expect(numberOf({ n: '.5' }, 'n', { ...rule, min: 0, integer: false })).toBe(0.5);
    for (const typed of ['0', '11', '2.5', '1e1', '-3', '0x5', 'ten', '']) {
      try {
        numberOf({ n: typed }, 'n', rule);
        throw new Error(`accepted ${typed}`);
      } catch (error) {
        expect(error).toBeInstanceOf(SettingsInputError);
        expect(error).toMatchObject({ field: 'Count', hint: '1 to 10', value: typed });
      }
    }
  });
});
