/**
 * Modal fields for settings forms and parsing of what a form submitted.
 *
 * Forms describe their fields with these builders and read submissions as
 * raw {@link SettingsFormValues}, so a rejected submission can be shown
 * again exactly as it was typed.
 */
import {
  ChannelSelectMenuBuilder,
  ChannelType,
  CheckboxGroupBuilder,
  ComponentType,
  FileUploadBuilder,
  LabelBuilder,
  RadioGroupBuilder,
  RoleSelectMenuBuilder,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
  UserSelectMenuBuilder,
  type ModalSubmitFields,
} from 'discord.js';
import { GuildSettingsError } from '../../core/guild-settings';
import { parseDurationMinutes } from '../../core/scheduling';
import type { PanelContext } from './panel-context';
import type { SettingsFormValues } from './session';

export const DESTINATION_CHANNEL_TYPES = [
  ChannelType.GuildText,
  ChannelType.GuildAnnouncement,
] as const;
export const SCOPE_CHANNEL_TYPES = [
  ...DESTINATION_CHANNEL_TYPES,
  ChannelType.GuildCategory,
  ChannelType.GuildForum,
  ChannelType.GuildMedia,
  ChannelType.GuildVoice,
  ChannelType.GuildStageVoice,
  ChannelType.PublicThread,
  ChannelType.PrivateThread,
  ChannelType.AnnouncementThread,
] as const;

/**
 * A rejected value the editor can correct: names the field, the accepted
 * range and what was typed, for the "not saved" notice.
 */
export class SettingsInputError extends GuildSettingsError {
  constructor(
    public readonly field: string,
    public readonly hint: string,
    public readonly value: string,
  ) {
    super('invalid', `Invalid value for ${field}`);
  }
}

export interface Choice {
  readonly value: string;
  readonly label: string;
}

export const radio = (
  id: string,
  label: string,
  choices: readonly Choice[],
  selected: string,
  description?: string,
): LabelBuilder => {
  const builder = new LabelBuilder().setLabel(label).setRadioGroupComponent(
    new RadioGroupBuilder()
      .setCustomId(id)
      .setRequired(true)
      .addOptions(...choices.map((choice) => ({ ...choice, default: choice.value === selected }))),
  );
  return description ? builder.setDescription(description) : builder;
};

/** Optional multi-choice; an empty selection is valid and Discord requires `required: false`. */
export const checkboxes = (
  id: string,
  label: string,
  choices: readonly Choice[],
  selected: readonly string[],
  description?: string,
): LabelBuilder => {
  const builder = new LabelBuilder().setLabel(label).setCheckboxGroupComponent(
    new CheckboxGroupBuilder()
      .setCustomId(id)
      .setRequired(false)
      .setMinValues(0)
      .setMaxValues(choices.length)
      .addOptions(
        ...choices.map((choice) => ({ ...choice, default: selected.includes(choice.value) })),
      ),
  );
  return description ? builder.setDescription(description) : builder;
};

/** A multi-select for choice lists longer than a checkbox group allows (up to 25). */
export const multiSelect = (
  id: string,
  label: string,
  choices: readonly Choice[],
  selected: readonly string[],
): LabelBuilder =>
  new LabelBuilder().setLabel(label).setStringSelectMenuComponent(
    new StringSelectMenuBuilder()
      .setCustomId(id)
      .setRequired(false)
      .setMinValues(0)
      .setMaxValues(choices.length)
      .addOptions(
        ...choices.map((choice) => ({ ...choice, default: selected.includes(choice.value) })),
      ),
  );

export const textField = (
  id: string,
  label: string,
  value: string,
  description: string,
  {
    required = true,
    maxLength = 24,
  }: { readonly required?: boolean; readonly maxLength?: number } = {},
): LabelBuilder =>
  new LabelBuilder()
    .setLabel(label)
    .setDescription(description)
    .setTextInputComponent(
      new TextInputBuilder()
        .setCustomId(id)
        .setStyle(TextInputStyle.Short)
        .setRequired(required)
        .setMaxLength(maxLength)
        .setValue(value.slice(0, maxLength)),
    );

/** Hidden or deleted channels never appear as selector defaults. */
export const channelField = (
  id: string,
  label: string,
  values: readonly string[],
  ctx: PanelContext,
  destination: boolean,
  description?: string,
): LabelBuilder => {
  const builder = new LabelBuilder().setLabel(label).setChannelSelectMenuComponent(
    new ChannelSelectMenuBuilder()
      .setCustomId(id)
      .setChannelTypes(...(destination ? DESTINATION_CHANNEL_TYPES : SCOPE_CHANNEL_TYPES))
      .setMinValues(0)
      .setMaxValues(destination ? 1 : 25)
      .setRequired(false)
      .setDefaultChannels(values.filter((value) => ctx.visibleChannelIds.has(value))),
  );
  return description ? builder.setDescription(description) : builder;
};

/** Deleted roles never appear as selector defaults. */
export const roleField = (
  id: string,
  label: string,
  values: readonly string[],
  ctx: PanelContext,
  maximum: number,
  description?: string,
): LabelBuilder => {
  const builder = new LabelBuilder().setLabel(label).setRoleSelectMenuComponent(
    new RoleSelectMenuBuilder()
      .setCustomId(id)
      .setMinValues(0)
      .setMaxValues(maximum)
      .setRequired(false)
      .setDefaultRoles(values.filter((value) => ctx.availableRoleIds.has(value))),
  );
  return description ? builder.setDescription(description) : builder;
};

/** Members who left never appear as selector defaults. */
export const userField = (
  id: string,
  label: string,
  values: readonly string[],
  ctx: PanelContext,
  maximum: number,
  description?: string,
): LabelBuilder => {
  const builder = new LabelBuilder().setLabel(label).setUserSelectMenuComponent(
    new UserSelectMenuBuilder()
      .setCustomId(id)
      .setMinValues(0)
      .setMaxValues(maximum)
      .setRequired(false)
      .setDefaultUsers(values.filter((value) => ctx.memberIds.has(value))),
  );
  return description ? builder.setDescription(description) : builder;
};

/**
 * One required image upload. Discord cannot show a previous upload, so a
 * form filled in again asks for the file anew; the bytes are validated
 * after submission, never trusted from the declared type.
 */
export const fileField = (id: string, label: string, description: string): LabelBuilder =>
  new LabelBuilder()
    .setLabel(label)
    .setDescription(description)
    .setFileUploadComponent(
      new FileUploadBuilder().setCustomId(id).setMinValues(1).setMaxValues(1).setRequired(true),
    );

/** The component type each field ID of a built form expects. */
export const expectedFieldTypes = (
  labels: readonly LabelBuilder[],
): ReadonlyMap<string, ComponentType> =>
  new Map(
    labels.map((label) => {
      const component = label.toJSON().component;
      return [component.custom_id, component.type];
    }),
  );

/**
 * Raw values of the expected fields. A field submitted with another
 * component type than the form declared is rejected, so a forged role
 * select cannot stand in for a channel select.
 */
export const readSubmission = (
  fields: Pick<ModalSubmitFields, 'fields'>,
  expected: ReadonlyMap<string, ComponentType>,
): SettingsFormValues => {
  const values: Record<string, string | readonly string[]> = {};
  for (const [id, type] of expected) {
    const field = fields.fields.get(id);
    if (!field) {
      values[id] = type === ComponentType.TextInput || type === ComponentType.RadioGroup ? '' : [];
      continue;
    }
    if (field.type !== type) throw new GuildSettingsError('invalid');
    if (field.type === ComponentType.TextInput) values[id] = field.value;
    else if (field.type === ComponentType.RadioGroup) values[id] = field.value ?? '';
    else if (field.type === ComponentType.Checkbox) values[id] = field.value ? ['true'] : [];
    else values[id] = [...field.values];
  }
  return values;
};

/** A single submitted choice that must be one of `choices`. */
export const oneOf = <T extends string>(
  values: SettingsFormValues,
  id: string,
  choices: readonly T[],
): T => {
  const value = values[id];
  const single = typeof value === 'string' ? value : value?.length === 1 ? value[0] : undefined;
  const match = choices.find((choice) => choice === single);
  if (match === undefined) throw new GuildSettingsError('invalid');
  return match;
};

/** Submitted selections, each of which must be one of `choices` when given. */
export const listOf = (
  values: SettingsFormValues,
  id: string,
  choices?: readonly string[],
): string[] => {
  const value = values[id];
  const list = value === undefined ? [] : typeof value === 'string' ? [value] : [...value];
  if (new Set(list).size !== list.length) throw new GuildSettingsError('invalid');
  if (choices && list.some((entry) => !choices.includes(entry)))
    throw new GuildSettingsError('invalid');
  return list;
};

export const textOf = (values: SettingsFormValues, id: string): string => {
  const value = values[id];
  if (typeof value !== 'string') throw new GuildSettingsError('invalid');
  return value;
};

export interface NumberRule {
  readonly min: number;
  readonly max: number;
  readonly integer: boolean;
  /** Field label shown in the "not saved" notice. */
  readonly label: string;
  /** Accepted range shown in the "not saved" notice. */
  readonly hint: string;
}

/** A plain decimal number within `rule`; exponent and prefix forms are rejected. */
export const numberOf = (values: SettingsFormValues, id: string, rule: NumberRule): number => {
  const raw = textOf(values, id).trim();
  const result = /^(?:\d+(?:\.\d*)?|\.\d+)$/.test(raw) ? Number(raw) : Number.NaN;
  if (
    !Number.isFinite(result) ||
    result < rule.min ||
    result > rule.max ||
    (rule.integer && !Number.isInteger(result))
  )
    throw new SettingsInputError(rule.label, rule.hint, raw);
  return result;
};

/** A duration such as `30m` or `1h30m`, as whole minutes within `rule`. */
export const durationMinutesOf = (
  values: SettingsFormValues,
  id: string,
  rule: Omit<NumberRule, 'integer'>,
): number => {
  const raw = textOf(values, id).trim();
  const result = parseDurationMinutes(raw);
  if (result === null || result < rule.min || result > rule.max)
    throw new SettingsInputError(rule.label, rule.hint, raw);
  return result;
};
