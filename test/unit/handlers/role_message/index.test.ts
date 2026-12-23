/**
 * Behaviour coverage for `/role panel` and its role-select form.
 *
 * Invariants pinned here: the ManageRoles gate (the panel hands out roles,
 * so an unprivileged caller never reaches the builder or the form); every
 * refusal is private and only the panel is public; and the customId the
 * buttons carry — `toggle_role|<roleId>` is the contract the
 * `toggle_role` handler parses.
 */
import { ComponentType, MessageFlags, PermissionFlagsBits } from 'discord.js';
import { describe, expect, it } from 'vitest';

import RolePanel from '../../../../src/handlers/commands/role/actions/panel';
import role_panel from '../../../../src/handlers/modals/role_panel';
import { buildFakeBot } from '../../../fixtures/discord/bot-fake';
import { buildGuild, buildGuildRoles } from '../../../fixtures/discord/guild-builder';
import {
  buildChatInputInteraction,
  buildModalSubmitInteraction,
  newInteractionSink,
} from '../../../fixtures/discord/interaction-builder';
import { buildGuildMember } from '../../../fixtures/discord/member-builder';
import { rejectLegacyEdits } from '../../../helpers/v2-edit';
import { expectV2Payload, ofType, texts } from '../../../fixtures/discord/v2-card';

const ROLE_A = '111111111111111111';
const ROLE_B = '222222222222222222';

interface Setup {
  readonly canManageRoles?: boolean;
  /** Roles the guild actually resolves; positions default to 1. */
  readonly existingRoles?: readonly {
    readonly id: string;
    readonly name: string;
    readonly position?: number;
    readonly permissions?: readonly bigint[];
  }[];
  readonly inGuild?: boolean;
  /** Position of the caller's highest role. */
  readonly callerPosition?: number;
}

const context = ({
  canManageRoles = true,
  existingRoles = [
    { id: ROLE_A, name: 'Alpha' },
    { id: ROLE_B, name: 'Beta' },
  ],
  inGuild = true,
  callerPosition = 5,
}: Setup) => {
  const guild = buildGuild({
    id: 'g1',
    roles: buildGuildRoles({ roles: existingRoles }),
    me: buildGuildMember({ id: 'bot', highestRolePosition: 10 }),
  });
  // The handlers check ManageRoles and the role hierarchy against the caller's.
  const member = buildGuildMember({
    id: 'caller',
    highestRolePosition: callerPosition,
    permissions: canManageRoles ? ['ManageRoles'] : [],
  });
  return { ...(inGuild ? { guild } : { guildId: null }), member, sink: newInteractionSink() };
};

/** `/role panel` with `role` (the fast path) or without (the form). */
const command = async (role: string | undefined, setup: Setup = {}) => {
  const { sink, ...base } = context(setup);
  const interaction = buildChatInputInteraction({
    ...base,
    options: role === undefined ? {} : { role },
    sink,
  });
  await new RolePanel().execute(interaction, buildFakeBot().bot);
  return sink;
};

/** The form submitted with `roleIds` (or a forged component type). */
const form = async (
  roleIds: readonly string[],
  setup: Setup = {},
  type: number = ComponentType.RoleSelect,
) => {
  const { sink, ...base } = context(setup);
  const interaction = buildModalSubmitInteraction({
    customId: 'role_panel',
    ...base,
    selects: { roles: { type, values: roleIds } },
    sink,
  });
  await new role_panel().execute(interaction, buildFakeBot().bot);
  return sink;
};

const refusal = (key: string) => [
  { content: key, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } },
];

describe('/role panel', () => {
  it('posts a one-role panel publicly from the role option', async () => {
    const sink = await command(ROLE_A);

    expect(sink.defers).toEqual([]);
    expect(sink.replies).toHaveLength(1);
    const payload = sink.replies[0] ?? {};
    const components = expectV2Payload(payload);
    expect(payload.flags).toBe(MessageFlags.IsComponentsV2);
    expect(payload.allowedMentions).toEqual({ parse: [] });
    expect(texts(components)).toEqual(['replies:role_message.prompt', `<@&${ROLE_A}>`]);
    expect(ofType(components, ComponentType.Section)[0]?.accessory).toEqual(
      expect.objectContaining({ custom_id: `toggle_role|${ROLE_A}` }),
    );
  });

  it('opens the role-select form without a role', async () => {
    const sink = await command(undefined);

    expect(sink.replies).toEqual([]);
    const modal = (
      sink.modals[0] as { toJSON: () => { custom_id: string; components: unknown[] } }
    ).toJSON();
    expect(modal.custom_id).toBe('role_panel');
    expect(JSON.stringify(modal.components)).toContain('"max_values":25');
  });

  it('refuses a caller without ManageRoles before any form', async () => {
    const sink = await command(undefined, { canManageRoles: false });

    expect(sink.modals).toEqual([]);
    expect(sink.replies).toEqual(refusal('replies:role_message.no_permission'));
  });

  it('answers guild_not_found outside a guild', async () => {
    const sink = await command(ROLE_A, { inGuild: false });

    expect(sink.replies).toEqual(refusal('errors:command.guild_not_found'));
  });

  it.each([
    ['grants a moderation permission', { permissions: [PermissionFlagsBits.ModerateMembers] }, 5],
    ["sits at the caller's highest role", { position: 5 }, 5],
    ['sits above the bot', { position: 10 }, 20],
  ])('refuses a role that %s privately', async (_label, role, callerPosition) => {
    const sink = await command(ROLE_A, {
      existingRoles: [{ id: ROLE_A, name: 'X', ...role }],
      callerPosition,
    });

    expect(sink.replies).toEqual([
      expect.objectContaining({
        content: 'replies:role_message.role_not_assignable',
        flags: MessageFlags.Ephemeral,
      }),
    ]);
  });
});

describe('role_panel form', () => {
  it('renders a section per chosen role with its toggle_role button beside it', async () => {
    const sink = await form([ROLE_A, ROLE_B]);

    const components = expectV2Payload(sink.replies[0] ?? {});
    expect(texts(components)).toEqual([
      'replies:role_message.prompt',
      `<@&${ROLE_A}>`,
      `<@&${ROLE_B}>`,
    ]);
    expect(ofType(components, ComponentType.Section).map((section) => section.accessory)).toEqual([
      expect.objectContaining({ custom_id: `toggle_role|${ROLE_A}` }),
      expect.objectContaining({ custom_id: `toggle_role|${ROLE_B}` }),
    ]);
  });

  it('spreads many roles over several public messages inside the component limit', async () => {
    const ids = Array.from({ length: 25 }, (_, index) =>
      String(100000000000000000n + BigInt(index)),
    );
    const sink = await form(ids, { existingRoles: ids.map((id) => ({ id, name: `Role ${id}` })) });

    expect(sink.replies).toHaveLength(1);
    expect(sink.followUps).toHaveLength(2);
    expect(ofType(expectV2Payload(sink.replies[0] ?? {}), ComponentType.Section)).toHaveLength(12);
    for (const followUp of sink.followUps) {
      expect(followUp.flags).toBe(MessageFlags.IsComponentsV2);
      expect(texts(expectV2Payload(followUp)).join('')).not.toContain('role_message.prompt');
    }
  });

  it('reports a failed follow-up privately instead of editing text onto the panel', async () => {
    const ids = Array.from({ length: 13 }, (_, index) =>
      String(100000000000000000n + BigInt(index)),
    );
    const { sink, ...base } = context({ existingRoles: ids.map((id) => ({ id, name: id })) });
    const interaction = buildModalSubmitInteraction({
      customId: 'role_panel',
      ...base,
      selects: { roles: { type: ComponentType.RoleSelect, values: ids } },
      sink,
    });
    rejectLegacyEdits(interaction);
    const deliver = interaction.followUp.bind(interaction);
    let calls = 0;
    Object.assign(interaction, {
      followUp: async (payload: Parameters<typeof deliver>[0]) => {
        calls += 1;
        if (calls === 1) throw new Error('Discord request failed');
        return deliver(payload);
      },
    });

    await new role_panel().execute(interaction, buildFakeBot().bot);

    expect(sink.replies).toHaveLength(1);
    expect(sink.editReplies).toEqual([]);
    expect(sink.followUps).toEqual([
      expect.objectContaining({
        content: expect.stringContaining('role_message.failed'),
        flags: MessageFlags.Ephemeral,
      }),
    ]);
  });

  it('names a role that has since been deleted instead of posting a dead button', async () => {
    const sink = await form([ROLE_A, ROLE_B], { existingRoles: [{ id: ROLE_A, name: 'Alpha' }] });

    expect(sink.replies).toEqual(refusal('replies:role_message.role_not_found'));
  });

  it('rechecks ManageRoles on submit', async () => {
    const sink = await form([ROLE_A], { canManageRoles: false });

    expect(sink.replies).toEqual(refusal('replies:role_message.no_permission'));
  });

  it.each([
    ['an empty selection', [], ComponentType.RoleSelect],
    ['a forged user select', [ROLE_A], ComponentType.UserSelect],
    [
      'more than 25 roles',
      Array.from({ length: 26 }, (_, index) => String(100000000000000000n + BigInt(index))),
      ComponentType.RoleSelect,
    ],
  ])('refuses %s privately', async (_label, ids, type) => {
    const sink = await form(ids, {}, type);

    expect(sink.replies).toEqual(refusal('replies:role_message.no_valid_id'));
    expect(sink.followUps).toEqual([]);
  });
});
