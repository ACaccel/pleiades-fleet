/**
 * Behaviour coverage for `/role panel`, the admin command that posts
 * the self-service role-claim panel.
 *
 * Two invariants carry real consequences and are pinned here: the
 * ManageRoles gate (the panel hands out roles, so an unprivileged caller
 * must never reach the builder), and the customId the buttons carry —
 * `toggle_role|<roleId>` is the contract the `toggle_role` button
 * handler parses, so a change on either side silently breaks the panel.
 */
import { ComponentType, MessageFlags, PermissionFlagsBits } from 'discord.js';
import { describe, expect, it } from 'vitest';

import RoleMessage from '../../../../src/handlers/commands/role_message/action';
import { buildFakeBot } from '../../../fixtures/discord/bot-fake';
import { buildGuild, buildGuildRoles } from '../../../fixtures/discord/guild-builder';
import {
  buildChatInputInteraction,
  newInteractionSink,
} from '../../../fixtures/discord/interaction-builder';
import { buildGuildMember } from '../../../fixtures/discord/member-builder';
import { expectV2Edit, rejectLegacyEdits } from '../../../helpers/v2-edit';
import { expectV2Payload, ofType, texts } from '../../../helpers/v2-message';

const ROLE_A = '111111111111111111';
const ROLE_B = '222222222222222222';

interface BuildInput {
  /** Raw `roles` option text, as Discord delivers it. */
  readonly roles: string;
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

const build = ({
  roles,
  canManageRoles = true,
  existingRoles = [
    { id: ROLE_A, name: 'Alpha' },
    { id: ROLE_B, name: 'Beta' },
  ],
  inGuild = true,
  callerPosition = 5,
}: BuildInput) => {
  const guild = buildGuild({
    id: 'g1',
    roles: buildGuildRoles({ roles: existingRoles }),
    me: buildGuildMember({ id: 'bot', highestRolePosition: 10 }),
  });
  const sink = newInteractionSink();
  // The handler checks ManageRoles and the role hierarchy against the caller's.
  const caller = buildGuildMember({
    id: 'caller',
    highestRolePosition: callerPosition,
    permissions: canManageRoles ? ['ManageRoles'] : [],
  });
  const interaction = buildChatInputInteraction({
    ...(inGuild ? { guild } : { guildId: null }),
    options: { roles },
    member: caller,
    sink,
  });
  return { interaction, sink };
};

const run = async (input: BuildInput) => {
  const { interaction, sink } = build(input);
  const { bot } = buildFakeBot();
  await new RoleMessage().execute(interaction, bot);
  return sink;
};

describe('role_message', () => {
  it('renders a section per mentioned role with its toggle_role button beside it', async () => {
    const sink = await run({ roles: `<@&${ROLE_A}> <@&${ROLE_B}>` });

    expect(sink.editReplies).toHaveLength(1);
    const payload = sink.editReplies[0];
    const components = expectV2Edit(payload ?? {});
    expect(payload?.allowedMentions).toEqual({ parse: [] });
    expect(texts(components)).toEqual([
      'replies:role_message.prompt',
      `<@&${ROLE_A}>`,
      `<@&${ROLE_B}>`,
    ]);
    const sections = ofType(components, ComponentType.Section);
    expect(sections.map((section) => section.accessory)).toEqual([
      expect.objectContaining({ custom_id: `toggle_role|${ROLE_A}` }),
      expect.objectContaining({ custom_id: `toggle_role|${ROLE_B}` }),
    ]);
  });

  it('offers a role named twice once', async () => {
    const sink = await run({ roles: `<@&${ROLE_A}> <@&${ROLE_A}>` });

    expect(ofType(expectV2Edit(sink.editReplies[0] ?? {}), ComponentType.Section)).toHaveLength(1);
  });

  it('spreads many roles over several messages inside the component limit', async () => {
    const ids = Array.from({ length: 25 }, (_, index) =>
      String(100000000000000000n + BigInt(index)),
    );
    const sink = await run({
      roles: ids.map((id) => `<@&${id}>`).join(' '),
      existingRoles: ids.map((id) => ({ id, name: `Role ${id}` })),
    });

    expect(sink.editReplies).toHaveLength(1);
    expect(sink.followUps).toHaveLength(2);
    const first = expectV2Edit(sink.editReplies[0] ?? {});
    expect(ofType(first, ComponentType.Section)).toHaveLength(12);
    for (const followUp of sink.followUps) {
      const components = expectV2Payload(followUp);
      expect(followUp.flags).toBe(MessageFlags.IsComponentsV2);
      expect(followUp.allowedMentions).toEqual({ parse: [] });
      expect(texts(components).join('')).not.toContain('role_message.prompt');
    }
    const buttonIds = [sink.editReplies[0] ?? {}, ...sink.followUps].flatMap((payload) =>
      ofType(
        expectV2Payload({ ...payload, content: undefined, embeds: undefined }),
        ComponentType.Button,
      ),
    );
    expect(buttonIds.map((button) => (button as { custom_id?: string }).custom_id)).toEqual(
      ids.map((id) => `toggle_role|${id}`),
    );
  });

  it('reports a failed follow-up privately instead of editing content onto the panel', async () => {
    const ids = Array.from({ length: 13 }, (_, index) =>
      String(100000000000000000n + BigInt(index)),
    );
    const { interaction, sink } = build({
      roles: ids.map((id) => `<@&${id}>`).join(' '),
      existingRoles: ids.map((id) => ({ id, name: `Role ${id}` })),
    });
    rejectLegacyEdits(interaction);
    let followUps = 0;
    const deliver = interaction.followUp.bind(interaction);
    Object.assign(interaction, {
      followUp: async (payload: Parameters<typeof deliver>[0]) => {
        followUps += 1;
        if (followUps === 1) throw new Error('Discord request failed');
        return deliver(payload);
      },
    });
    const { bot } = buildFakeBot();

    await new RoleMessage().execute(interaction, bot);

    // The panel was posted as V2, so the error text goes out as a separate ephemeral follow-up.
    expect(sink.editReplies).toHaveLength(1);
    expect(sink.editReplies[0]?.content).toBe('');
    expect(sink.followUps).toHaveLength(1);
    expect(sink.followUps[0]).toMatchObject({
      content: expect.stringContaining('role_message.failed'),
      flags: MessageFlags.Ephemeral,
    });
  });

  it('refuses more roles than a panel can offer without posting anything', async () => {
    const ids = Array.from({ length: 26 }, (_, index) =>
      String(100000000000000000n + BigInt(index)),
    );
    const sink = await run({ roles: ids.map((id) => `<@&${id}>`).join(' ') });

    expect(sink.editReplies).toEqual([{ content: 'replies:role_message.too_many' }]);
    expect(sink.followUps).toEqual([]);
  });

  it('refuses a caller without ManageRoles and builds no panel', async () => {
    const sink = await run({ roles: `<@&${ROLE_A}>`, canManageRoles: false });

    expect(sink.editReplies).toEqual([{ content: 'replies:role_message.no_permission' }]);
  });

  it('rejects an option that is not a list of role mentions', async () => {
    const sink = await run({ roles: 'Alpha, Beta' });

    expect(sink.editReplies).toEqual([{ content: 'replies:role_message.format_error' }]);
  });

  it('names the role it could not resolve rather than posting a dead button', async () => {
    const sink = await run({
      roles: `<@&${ROLE_A}> <@&${ROLE_B}>`,
      existingRoles: [{ id: ROLE_A, name: 'Alpha' }],
    });

    expect(sink.editReplies).toEqual([{ content: 'replies:role_message.role_not_found' }]);
  });

  it('answers guild_not_found outside a guild', async () => {
    const sink = await run({ roles: `<@&${ROLE_A}>`, inGuild: false });

    expect(sink.editReplies).toEqual([{ content: 'errors:command.guild_not_found' }]);
  });

  it('refuses a role that grants a moderation permission', async () => {
    const sink = await run({
      roles: `<@&${ROLE_A}>`,
      existingRoles: [
        { id: ROLE_A, name: 'Mods', permissions: [PermissionFlagsBits.ModerateMembers] },
      ],
    });

    expect(sink.editReplies).toEqual([
      expect.objectContaining({ content: 'replies:role_message.role_not_assignable' }),
    ]);
  });

  it("refuses a role at or above the caller's highest role", async () => {
    const sink = await run({
      roles: `<@&${ROLE_A}>`,
      existingRoles: [{ id: ROLE_A, name: 'Senior', position: 5 }],
      callerPosition: 5,
    });

    expect(sink.editReplies).toEqual([
      expect.objectContaining({ content: 'replies:role_message.role_not_assignable' }),
    ]);
  });

  it('refuses a role the bot cannot manage', async () => {
    const sink = await run({
      roles: `<@&${ROLE_A}>`,
      existingRoles: [{ id: ROLE_A, name: 'Above bot', position: 10 }],
      callerPosition: 20,
    });

    expect(sink.editReplies).toEqual([
      expect.objectContaining({ content: 'replies:role_message.role_not_assignable' }),
    ]);
  });
});
