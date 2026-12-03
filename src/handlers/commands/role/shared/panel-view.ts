/**
 * Components V2 view of the `/role panel` message: one section per role,
 * with a button that toggles it beside the role's mention.
 *
 * The button keeps the `toggle_role|<roleId>` custom ID that panels posted
 * as legacy button rows already carry, so both kinds are served by the same
 * handler.
 */
import { ButtonStyle, ContainerBuilder, type Role } from 'discord.js';

import {
  actionButton,
  sectionWithButton,
  textBlock,
  type V2TopLevelComponent,
} from '../../../../infra/discord/v2';
import { EMBED_COLORS } from '../../../../infra/discord/presentation-colors';
import { encodeId } from '../../../../infra/discord/custom-id';

/** One panel message holds a heading plus this many three-component sections (40 in all). */
const ROLES_PER_PANEL = 12;

/** Roles one command may offer: what a legacy panel's five button rows held. */
export const MAX_PANEL_ROLES = 25;

interface PanelText {
  readonly prompt: string;
  readonly toggle: string;
}

/**
 * The panel messages for `roles`, in order; the first carries the prompt.
 * Mentions in them never notify (the caller sends `allowedMentions: none`).
 */
export const buildRolePanels = (
  roles: readonly Pick<Role, 'id'>[],
  text: PanelText,
): V2TopLevelComponent[][] => {
  const panels: V2TopLevelComponent[][] = [];
  for (let start = 0; start < roles.length; start += ROLES_PER_PANEL) {
    const container = new ContainerBuilder().setAccentColor(EMBED_COLORS.info);
    if (start === 0) container.addTextDisplayComponents(textBlock(text.prompt));
    for (const role of roles.slice(start, start + ROLES_PER_PANEL))
      container.addSectionComponents(
        sectionWithButton(
          `<@&${role.id}>`,
          actionButton(encodeId('toggle_role', role.id), text.toggle, ButtonStyle.Primary),
        ),
      );
    panels.push([container]);
  }
  return panels;
};
