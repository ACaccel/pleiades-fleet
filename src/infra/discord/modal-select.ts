/**
 * Reading the user, role and mentionable selects of a submitted modal.
 *
 * Built forms put each select inside a label (`LabelBuilder`); on submit
 * Discord returns the chosen snowflakes per select. The values come from
 * the client, so the reader checks the component type the form declared
 * and the snowflake shape, and the caller rechecks everything it resolves.
 */
import type { ComponentType } from 'discord.js';
import {
  LabelBuilder,
  RoleSelectMenuBuilder,
  UserSelectMenuBuilder,
  type ModalSubmitFields,
} from 'discord.js';

const SNOWFLAKE = /^\d{17,20}$/u;

/**
 * The IDs chosen in select `id` of type `type`; `[]` when the select was
 * left empty or is absent, `undefined` when it was forged (another type,
 * more than `max` values or a value that is not a snowflake).
 */
export const selectedIds = (
  fields: Pick<ModalSubmitFields, 'fields'>,
  id: string,
  type: ComponentType.UserSelect | ComponentType.RoleSelect,
  max: number,
): string[] | undefined => {
  const field = fields.fields.get(id);
  if (field === undefined) return [];
  if (field.type !== type || !('values' in field)) return undefined;
  const values: readonly unknown[] = field.values;
  if (values.length > max) return undefined;
  if (!values.every((value): value is string => typeof value === 'string' && SNOWFLAKE.test(value)))
    return undefined;
  return [...new Set(values)];
};

interface SelectLabel {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
  readonly min: number;
  readonly max: number;
}

/** A labelled role select for a modal. */
export const roleSelectLabel = ({
  id,
  label,
  description,
  min,
  max,
}: SelectLabel): LabelBuilder => {
  const builder = new LabelBuilder().setLabel(label).setRoleSelectMenuComponent(
    new RoleSelectMenuBuilder()
      .setCustomId(id)
      .setMinValues(min)
      .setMaxValues(max)
      .setRequired(min > 0),
  );
  return description === undefined ? builder : builder.setDescription(description);
};

/** A labelled user select for a modal. */
export const userSelectLabel = ({
  id,
  label,
  description,
  min,
  max,
}: SelectLabel): LabelBuilder => {
  const builder = new LabelBuilder().setLabel(label).setUserSelectMenuComponent(
    new UserSelectMenuBuilder()
      .setCustomId(id)
      .setMinValues(min)
      .setMaxValues(max)
      .setRequired(min > 0),
  );
  return description === undefined ? builder : builder.setDescription(description);
};
