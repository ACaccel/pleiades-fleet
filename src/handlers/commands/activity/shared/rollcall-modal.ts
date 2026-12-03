import { ComponentType, ModalBuilder } from 'discord.js';
import type { BoundTranslate } from '../../../../core/i18n';
import { decodeId, encodeId } from '../../../../infra/discord/custom-id';
import {
  roleSelectLabel,
  selectedIds,
  userSelectLabel,
} from '../../../../infra/discord/modal-select';
import type { RollCallSelection } from './rollcall-resolve-targets';

/** Modal custom ID prefix; the deadline offset in seconds (or `-`) rides in the payload. */
const ROLL_CALL_MODAL = 'rollcall_targets';
/** Discord's limit on one select. */
const MAX_SELECTED = 25;

/** The `/activity rollcall` form: members and roles to call, each up to 25. */
export const buildRollCallModal = (t: BoundTranslate, offsetMs: number | undefined): ModalBuilder =>
  new ModalBuilder()
    .setCustomId(
      encodeId(ROLL_CALL_MODAL, offsetMs === undefined ? '-' : Math.round(offsetMs / 1000)),
    )
    .setTitle(t('replies:roll_call.modal_title'))
    .addLabelComponents(
      userSelectLabel({
        id: 'users',
        label: t('replies:roll_call.modal_users'),
        min: 0,
        max: MAX_SELECTED,
      }),
      roleSelectLabel({
        id: 'roles',
        label: t('replies:roll_call.modal_roles'),
        description: t('replies:roll_call.modal_hint'),
        min: 0,
        max: MAX_SELECTED,
      }),
    );

/**
 * The deadline offset carried by the form, `undefined` for none, or `null`
 * for a custom ID this form never produced.
 */
export const readRollCallOffset = (customId: string): number | undefined | null => {
  const [raw] = decodeId(customId, ROLL_CALL_MODAL, 1) ?? [];
  if (raw === undefined) return null;
  if (raw === '-') return undefined;
  const seconds = /^\d{1,6}$/u.test(raw) ? Number(raw) : Number.NaN;
  // The command validated it; a forged ID gets the same one-minute-to-one-day bounds.
  return seconds >= 60 && seconds <= 86_400 ? seconds * 1000 : null;
};

/** The chosen members and roles, or `undefined` for a forged submission. */
export const readRollCallSelection = (
  fields: Parameters<typeof selectedIds>[0],
): RollCallSelection | undefined => {
  const userIds = selectedIds(fields, 'users', ComponentType.UserSelect, MAX_SELECTED);
  const roleIds = selectedIds(fields, 'roles', ComponentType.RoleSelect, MAX_SELECTED);
  return userIds === undefined || roleIds === undefined ? undefined : { userIds, roleIds };
};
