import { MessageFlags } from 'discord.js';
import { describe, expect, it, vi } from 'vitest';
import type { CommandAction, CommandOptions } from '../../../src/handlers/commands/command';
import { GroupedCommand } from '../../../src/handlers/commands/grouped-command';
import '../../../src/handlers/commands';
import { COMMAND_REGISTRY } from '../../../src/handlers/commands/registry.generated';
import { buildFakeBot } from '../../fixtures/discord/bot-fake';
import {
  buildAutocompleteInteraction,
  buildChatInputInteraction,
  newInteractionSink,
} from '../../fixtures/discord/interaction-builder';

class Action implements CommandAction {
  public execute = vi.fn(async () => undefined);
  public autocomplete = vi.fn(async () => [{ name: 'Visible result', value: 'result' }]);
  public validateBotConfig = vi.fn((_config: unknown): void => {});

  constructor(public readonly options?: CommandOptions) {}
}

const chatRequest = (name: string | null, group: string | null = null) => {
  const sink = newInteractionSink();
  const interaction = buildChatInputInteraction({
    subcommand: name,
    subcommandGroup: group,
    sink,
  });
  return { interaction, sink };
};

const autocompleteRequest = (name: string | null, group: string | null = null) => {
  const sink = newInteractionSink();
  const interaction = buildAutocompleteInteraction({
    subcommand: name,
    subcommandGroup: group,
    sink,
  });
  return { interaction, sink };
};

const build = () => {
  const rootAction = new Action();
  const groupedAction = new Action();
  const command = new GroupedCommand({
    name: 'example',
    category: 'utility',
    routes: [
      { name: 'list', action: rootAction },
      { group: 'manager', name: 'add', action: groupedAction },
    ],
  });
  return { command, rootAction, groupedAction, bot: buildFakeBot().bot };
};

describe('GroupedCommand routing boundaries', () => {
  it.each([
    ['unknown subcommand', 'obsolete', null],
    ['missing subcommand', null, null],
    ['missing group', 'add', null],
    ['unknown group', 'add', 'obsolete'],
    ['wrong group for root action', 'list', 'manager'],
  ] as const)('rejects %s without executing an action', async (_label, name, group) => {
    const { command: grouped, rootAction, groupedAction, bot } = build();
    const { interaction, sink } = chatRequest(name, group);
    await grouped.execute(interaction, bot);
    expect(sink.replies).toEqual([
      { content: 'errors:command.not_found', flags: MessageFlags.Ephemeral },
    ]);
    expect(rootAction.execute).not.toHaveBeenCalled();
    expect(groupedAction.execute).not.toHaveBeenCalled();
  });

  it.each([
    ['obsolete', null],
    [null, null],
    ['add', null],
    ['add', 'obsolete'],
    ['list', 'manager'],
  ] as const)('returns no suggestions for invalid route %s/%s', async (name, group) => {
    const { command: grouped, rootAction, groupedAction, bot } = build();
    const { interaction, sink } = autocompleteRequest(name, group);
    expect(grouped.autocomplete).toBeTypeOf('function');
    const suggestions = await grouped.autocomplete!(interaction, bot);
    expect(suggestions).toEqual([]);
    expect(rootAction.autocomplete).not.toHaveBeenCalled();
    expect(groupedAction.autocomplete).not.toHaveBeenCalled();
    expect(sink.replies).toEqual([]);
  });
});

describe('GroupedCommand route availability', () => {
  const buildGated = () => {
    const gated = new Action();
    const command = new GroupedCommand({
      name: 'example',
      category: 'utility',
      routes: [
        { name: 'list', action: new Action() },
        { name: 'sync', action: gated, isAvailable: (config) => config === 'on' },
        { group: 'manager', name: 'add', action: new Action(), isAvailable: () => false },
        { group: 'manager', name: 'remove', action: new Action() },
      ],
    });
    return { command, gated };
  };
  const names = (command: GroupedCommand) => ({
    root: command.config.subcommands?.map((entry) => entry.name),
    manager: command.config.subcommandGroups?.[0]?.subcommands.map((entry) => entry.name),
  });

  it('offers every route until a bot configuration is applied', () => {
    expect(names(buildGated().command)).toEqual({
      root: ['list', 'sync'],
      manager: ['add', 'remove'],
    });
  });

  it('leaves out routes the bot configuration makes unavailable', () => {
    const { command } = buildGated();
    command.applyBotConfig('off');
    expect(names(command)).toEqual({ root: ['list'], manager: ['remove'] });
    command.applyBotConfig('on');
    expect(names(command)).toEqual({ root: ['list', 'sync'], manager: ['remove'] });
  });

  it('keeps an unavailable route executable for stale registrations', async () => {
    const { command, gated } = buildGated();
    command.applyBotConfig('off');
    const { interaction } = chatRequest('sync');
    const { bot } = buildFakeBot();
    await command.execute(interaction, bot);
    expect(gated.execute).toHaveBeenCalledOnce();
  });
});

describe('GroupedCommand disabled routes', () => {
  const buildDisabled = () => {
    const disabled = new Action();
    const command = new GroupedCommand({
      name: 'example',
      category: 'utility',
      routes: [
        { name: 'list', action: new Action() },
        { group: 'manager', name: 'add', action: disabled },
        { group: 'manager', name: 'remove', action: new Action() },
      ],
    });
    command.applyBotConfig({ disabled_command_routes: ['example manager add'] });
    return { command, disabled };
  };

  it('names each route as typed after the slash', () => {
    expect(buildDisabled().command.routePaths()).toEqual([
      'example list',
      'example manager add',
      'example manager remove',
    ]);
  });

  it('leaves a disabled route out of registration and /help', () => {
    const { command } = buildDisabled();
    expect(command.config.subcommands?.map((entry) => entry.name)).toEqual(['list']);
    expect(command.config.subcommandGroups?.[0]?.subcommands.map((entry) => entry.name)).toEqual([
      'remove',
    ]);
  });

  it('refuses a stale registration of a disabled route privately', async () => {
    const { command, disabled } = buildDisabled();
    const { interaction, sink } = chatRequest('add', 'manager');
    await command.execute(interaction, buildFakeBot().bot);
    expect(disabled.execute).not.toHaveBeenCalled();
    expect(sink.replies).toEqual([
      { content: 'errors:command.route_disabled', flags: MessageFlags.Ephemeral },
    ]);
    const { interaction: typing } = autocompleteRequest('add', 'manager');
    expect(await command.autocomplete!(typing, buildFakeBot().bot)).toEqual([]);
    expect(disabled.autocomplete).not.toHaveBeenCalled();
  });

  it('enables every route again when the configuration lists none', () => {
    const { command } = buildDisabled();
    command.applyBotConfig({});
    expect(command.config.subcommandGroups?.[0]?.subcommands).toHaveLength(2);
  });
});

describe('GroupedCommand startup validation', () => {
  it('validates a shared child once while also validating distinct children', () => {
    const shared = new Action();
    const distinct = new Action();
    const command = new GroupedCommand({
      name: 'example',
      category: 'utility',
      routes: [
        { group: 'manager', name: 'add', action: shared },
        { group: 'manager', name: 'remove', action: shared },
        { name: 'list', action: distinct },
      ],
    });
    const config = { endpoint: 'https://example.test' };
    command.validateBotConfig(config);
    expect(shared.validateBotConfig).toHaveBeenCalledExactlyOnceWith(config);
    expect(distinct.validateBotConfig).toHaveBeenCalledExactlyOnceWith(config);
  });

  it('propagates child configuration failures so invalid roots cannot register silently', () => {
    const { command, groupedAction } = build();
    const failure = new Error('Required configuration is missing');
    groupedAction.validateBotConfig.mockImplementation(() => {
      throw failure;
    });
    expect(() => command.validateBotConfig({})).toThrow(failure);
  });

  it.each([undefined, 'manager'])('rejects ambiguous duplicate routes in group %s', (group) => {
    const route = { name: 'add', ...(group ? { group } : {}) };
    expect(
      () =>
        new GroupedCommand({
          name: 'example',
          category: 'utility',
          routes: [
            { ...route, action: new Action() },
            { ...route, action: new Action() },
          ],
        }),
    ).toThrow(/Duplicate command route/u);
  });

  it("registers each route with its action's options", () => {
    const options = { user: [{ name: 'user', required: true }] };
    const command = new GroupedCommand({
      name: 'example',
      category: 'utility',
      routes: [
        { group: 'manager', name: 'add', action: new Action(options) },
        { name: 'list', action: new Action() },
      ],
    });
    expect(command.config.subcommandGroups?.[0]?.subcommands).toEqual([{ name: 'add', options }]);
    expect(command.config.subcommands).toEqual([{ name: 'list' }]);
  });
});

describe('consolidated public registry', () => {
  it.each(['feed', 'reply', 'activity', 'giveaway', 'ai', 'thread', 'traffic'] as const)(
    'publishes a usable grouped %s command',
    (name) => {
      const command = new COMMAND_REGISTRY[name]();
      expect(command).toBeInstanceOf(GroupedCommand);
      expect(command.config.name).toBe(name);
      expect(command.config.subcommands?.length).toBeGreaterThan(0);
      expect(command.config.options).toBeUndefined();
    },
  );

  it.each([
    'feed_subscribe',
    'feed_unsubscribe',
    'feed_list',
    'add_reply',
    'delete_reply',
    'list_reply',
    'activity_create',
    'activity_delete',
    'giveaway_create',
    'giveaway_delete',
    'ai_settings',
    'ai_status',
    'ai_whitelist_add',
    'ai_whitelist_remove',
    'ai_whitelist_list',
    'thread_ban',
    'thread_allow',
    'thread_list',
    'thread_claim',
    'thread_manager',
    'traffic_me',
    'traffic_user',
    'traffic_channel',
    'traffic_apps',
    'traffic_emoji',
    'traffic_sticker',
    'emoji_frequency',
    'sticker_frequency',
    'db_list_message',
  ])('does not publish the retired %s entry', (name) => {
    expect(COMMAND_REGISTRY).not.toHaveProperty(name);
  });
});
