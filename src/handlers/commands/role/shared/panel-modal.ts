import { ComponentType, ModalBuilder } from 'discord.js';
import type { BoundTranslate } from '../../../../core/i18n';
import { encodeId } from '../../../../infra/discord/custom-id';
import { roleSelectLabel, selectedIds } from '../../../../infra/discord/modal-select';
import { MAX_PANEL_ROLES } from './panel-view';

/** Modal custom ID and the handler directory that answers it. */
const ROLE_PANEL_MODAL = 'role_panel';
const ROLES_FIELD = 'roles';

/** The `/role panel` form: one role select of up to {@link MAX_PANEL_ROLES} roles. */
export const buildRolePanelModal = (t: BoundTranslate): ModalBuilder =>
  new ModalBuilder()
    .setCustomId(encodeId(ROLE_PANEL_MODAL))
    .setTitle(t('replies:role_message.modal_title'))
    .addLabelComponents(
      roleSelectLabel({
        id: ROLES_FIELD,
        label: t('replies:role_message.modal_roles'),
        description: t('replies:role_message.modal_roles_hint', { max: MAX_PANEL_ROLES }),
        min: 1,
        max: MAX_PANEL_ROLES,
      }),
    );

/** The roles chosen in the form, or `undefined` for a forged submission. */
export const readRolePanelModal = (
  fields: Parameters<typeof selectedIds>[0],
): string[] | undefined =>
  selectedIds(fields, ROLES_FIELD, ComponentType.RoleSelect, MAX_PANEL_ROLES);
