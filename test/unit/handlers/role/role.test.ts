import { ApplicationCommandOptionType, InteractionContextType, MessageFlags } from 'discord.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Role from '../../../../src/handlers/commands/role';
import RolePanelAction from '../../../../src/handlers/commands/role/actions/panel';
import TempRoleCreateAction from '../../../../src/handlers/commands/role/actions/temp-create';
import TempRoleListAction from '../../../../src/handlers/commands/role/actions/temp-list';
import TempRoleCancelAction from '../../../../src/handlers/commands/role/actions/temp-cancel';
import { localizeCommandConfig } from '../../../../src/handlers/commands/command';
import { buildCommandJsonBody } from '../../../../src/handlers/commands/command-builder';
import { chatInputBody } from '../../../helpers/command-body';
import { buildFakeBot } from '../../../fixtures/discord/bot-fake';
import {
  buildChatInputInteraction,
  newInteractionSink,
} from '../../../fixtures/discord/interaction-builder';

const routedInteraction = (group: string | null, name: string) => {
  const sink = newInteractionSink();
  const interaction = buildChatInputInteraction({
    commandName: 'role',
    subcommand: name,
    subcommandGroup: group,
    sink,
  });
  return { interaction, sink };
};

afterEach(() => vi.restoreAllMocks());

describe('/role', () => {
  it('keeps member actions accessible and registers the grouped role options', () => {
    const { bot } = buildFakeBot();
    const body = chatInputBody(
      buildCommandJsonBody(localizeCommandConfig(new Role().config, bot.translator)),
    );
    expect(body.name).toBe('role');
    expect(body.contexts).toEqual([InteractionContextType.Guild]);
    expect(body.default_member_permissions ?? null).toBeNull();
    expect(body.options?.map(({ name, type }) => [name, type])).toEqual([
      ['temp', ApplicationCommandOptionType.SubcommandGroup],
      ['panel', ApplicationCommandOptionType.Subcommand],
    ]);
    expect(body.options).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'panel',
          options: [expect.objectContaining({ name: 'role', type: 8, required: false })],
        }),
        expect.objectContaining({
          name: 'temp',
          options: [
            expect.objectContaining({
              name: 'create',
              options: [
                expect.objectContaining({
                  name: 'name',
                  type: 3,
                  required: true,
                  min_length: 1,
                  max_length: 90,
                }),
                expect.objectContaining({
                  name: 'days',
                  type: 4,
                  required: false,
                  min_value: 1,
                  max_value: 30,
                }),
              ],
            }),
            expect.objectContaining({ name: 'list' }),
            expect.objectContaining({
              name: 'cancel',
              options: [
                expect.objectContaining({
                  name: 'role',
                  type: ApplicationCommandOptionType.String,
                  required: true,
                  autocomplete: true,
                }),
              ],
            }),
          ],
        }),
      ]),
    );
  });

  it.each([
    { group: null, name: 'panel', action: RolePanelAction },
    { group: 'temp', name: 'create', action: TempRoleCreateAction },
    { group: 'temp', name: 'list', action: TempRoleListAction },
    { group: 'temp', name: 'cancel', action: TempRoleCancelAction },
  ])('routes $group/$name to its action', async ({ group, name, action }) => {
    const actions = [
      RolePanelAction,
      TempRoleCreateAction,
      TempRoleListAction,
      TempRoleCancelAction,
    ];
    const spies = actions.map((command) =>
      vi.spyOn(command.prototype, 'execute').mockResolvedValue(undefined),
    );
    const { interaction, sink } = routedInteraction(group, name);
    const { bot } = buildFakeBot();

    await new Role().execute(interaction, bot);

    for (const [index, command] of actions.entries()) {
      if (command === action) expect(spies[index]).toHaveBeenCalledWith(interaction, bot);
      else expect(spies[index]).not.toHaveBeenCalled();
    }
    expect(sink.replies).toEqual([]);
  });

  it.each([
    { group: null, name: 'create' },
    { group: null, name: 'sync' },
    { group: 'temp', name: 'delete' },
    { group: 'temp', name: 'panel' },
    { group: 'unknown', name: 'list' },
  ])('rejects an unknown path privately: $group/$name', async ({ group, name }) => {
    const { interaction, sink } = routedInteraction(group, name);
    const { bot } = buildFakeBot();
    await new Role().execute(interaction, bot);
    expect(sink.replies).toEqual([
      { content: 'errors:command.not_found', flags: MessageFlags.Ephemeral },
    ]);
  });

  it('validates the member role cap through the grouped root', () => {
    const command = new Role();
    expect(() => command.validateBotConfig({})).not.toThrow();
    expect(() => command.validateBotConfig({ temp_role: { maxActivePerMember: 0 } })).toThrow();
  });
});
