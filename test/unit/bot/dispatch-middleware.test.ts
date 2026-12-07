/**
 * Routing contract of the dispatch middleware.
 *
 * The middleware is a switch over the interaction discriminant, and the
 * autocomplete arm is the one that must not be reached by any other:
 * `executeCommand` replies on a handler miss, and an autocomplete
 * interaction has no reply channel — that call would reject, escape to
 * the bridge, and be retried there against the same dead interaction.
 *
 * The dispatchers themselves are stubbed; what is asserted here is
 * which one was picked and that `next()` still ran, so the
 * observability stages behind dispatch keep firing.
 */
/* eslint-disable import-x/first */
import { MessageFlags } from 'discord.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// The handler barrels pull in the generated registry, and with it every
// handler in the tree. Stub them; this suite is about the switch.
import { barrelStubs } from '../../fixtures/handler-barrel-stubs';

// `vi.hoisted` so the spies exist before the hoisted `vi.mock` factory
// closes over them.
const dispatchers = vi.hoisted(() => ({
  executeCommand: vi.fn(async () => undefined),
  executeAutocomplete: vi.fn(async () => undefined),
  executeButton: vi.fn(async () => undefined),
  executeModal: vi.fn(async () => undefined),
  executeSSM: vi.fn(async () => undefined),
}));

vi.mock('@cmd', () => ({
  ...barrelStubs.cmd,
  executeCommand: dispatchers.executeCommand,
  executeAutocomplete: dispatchers.executeAutocomplete,
}));
vi.mock('@button', () => ({ ...barrelStubs.button, executeButton: dispatchers.executeButton }));
vi.mock('@modal', () => ({ ...barrelStubs.modal, executeModal: dispatchers.executeModal }));
vi.mock('@select-menu', () => ({ ...barrelStubs.selectMenu, executeSSM: dispatchers.executeSSM }));

import { createDispatchMiddleware } from '../../../src/bot/middlewares';
import type { InteractionContext } from '../../../src/core/plugin';
import { buildFakeBot } from '../../fixtures/discord/bot-fake';
import {
  buildAutocompleteInteraction,
  buildButtonInteraction,
  buildChatInputInteraction,
  buildModalSubmitInteraction,
  buildStringSelectInteraction,
} from '../../fixtures/discord/interaction-builder';

/** An interaction that is only a select menu of the given kind, as the router sees it. */
const selectMenuOf = (kind: 'channel' | 'role'): Record<string, unknown> => ({
  isAutocomplete: (): boolean => false,
  isChatInputCommand: (): boolean => false,
  isContextMenuCommand: (): boolean => false,
  isModalSubmit: (): boolean => false,
  isButton: (): boolean => false,
  isStringSelectMenu: (): boolean => false,
  isChannelSelectMenu: (): boolean => kind === 'channel',
  isRoleSelectMenu: (): boolean => kind === 'role',
  isRepliable: (): boolean => true,
  reply: vi.fn(),
});

const { bot } = buildFakeBot();

const run = async (interaction: unknown): Promise<{ nextCalls: number }> => {
  let nextCalls = 0;
  const middleware = createDispatchMiddleware(bot);
  await middleware.run(
    { interaction, state: new Map() } as unknown as InteractionContext,
    async () => {
      nextCalls += 1;
    },
  );
  return { nextCalls };
};

describe('dispatch middleware', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('routes an autocomplete interaction to the autocomplete dispatcher', async () => {
    const interaction = buildAutocompleteInteraction({ commandName: 'feed_unsubscribe' });

    const { nextCalls } = await run(interaction);

    expect(dispatchers.executeAutocomplete).toHaveBeenCalledTimes(1);
    expect(dispatchers.executeAutocomplete).toHaveBeenCalledWith(interaction, bot);
    // The command dispatcher would reply to a handler miss, which this
    // interaction cannot accept.
    expect(dispatchers.executeCommand).not.toHaveBeenCalled();
    expect(nextCalls).toBe(1);
  });

  it('still routes a chat-input command to the command dispatcher', async () => {
    const interaction = buildChatInputInteraction({ commandName: 'feed_unsubscribe' });

    const { nextCalls } = await run(interaction);

    expect(dispatchers.executeCommand).toHaveBeenCalledTimes(1);
    expect(dispatchers.executeAutocomplete).not.toHaveBeenCalled();
    expect(nextCalls).toBe(1);
  });

  it('blocks disabled creation while preserving the rest of the chain', async () => {
    const interaction = buildChatInputInteraction({
      commandName: 'giveaway',
      subcommand: 'create',
      guildId: 'guild-1',
    });
    const reply = vi.spyOn(interaction, 'reply');
    const { bot: configured } = buildFakeBot({
      commandHandlers: new Map(),
      guildSettings: { isEnabled: () => false, get: () => ({}) },
    });
    const next = vi.fn();
    const state = new Map<string, unknown>();
    await createDispatchMiddleware(configured).run(
      { interaction, state } as unknown as InteractionContext,
      next,
    );
    expect(dispatchers.executeCommand).not.toHaveBeenCalled();
    expect(reply).toHaveBeenCalledWith(
      expect.objectContaining({ content: 'replies:settings.feature_disabled' }),
    );
    expect(next).toHaveBeenCalledOnce();
    // A refused interaction is not a use of the feature.
    expect(state.get('usage.refused')).toBe(true);
  });

  it('allows cleanup after the feature is disabled', async () => {
    const interaction = buildChatInputInteraction({
      commandName: 'giveaway',
      subcommand: 'cancel',
      guildId: 'guild-1',
    });
    const { bot: configured } = buildFakeBot({
      commandHandlers: new Map(),
      guildSettings: { isEnabled: () => false, get: () => ({}) },
    });
    const state = new Map<string, unknown>();
    await createDispatchMiddleware(configured).run(
      { interaction, state } as unknown as InteractionContext,
      async () => {},
    );
    expect(dispatchers.executeCommand).toHaveBeenCalledWith(interaction, configured);
    expect(state.has('usage.refused')).toBe(false);
  });

  const entertainmentBot = (enabled: boolean, cooldownSeconds: number) =>
    buildFakeBot({
      commandHandlers: new Map(),
      guildSettings: {
        isEnabled: () => true,
        get: () => ({ settings: { entertainment: { gay: { enabled, cooldownSeconds } } } }),
      },
    }).bot;
  const runGay = async (
    middleware: ReturnType<typeof createDispatchMiddleware>,
    userId = 'u-1',
  ) => {
    const interaction = buildChatInputInteraction({
      commandName: 'fun',
      subcommand: 'gay',
      guildId: 'guild-1',
      userId,
    });
    const reply = vi.spyOn(interaction, 'reply');
    await middleware.run(
      { interaction, state: new Map() } as unknown as InteractionContext,
      async () => {},
    );
    return reply;
  };

  it('blocks an individually disabled entertainment command', async () => {
    const reply = await runGay(createDispatchMiddleware(entertainmentBot(false, 0)));
    expect(dispatchers.executeCommand).not.toHaveBeenCalled();
    expect(reply).toHaveBeenCalledWith(
      expect.objectContaining({ content: 'replies:settings.entertainment_disabled' }),
    );
  });

  it('reserves entertainment cooldowns per member and application', async () => {
    const configured = entertainmentBot(true, 30);
    const middleware = createDispatchMiddleware(configured);
    await runGay(middleware);
    const blocked = await runGay(middleware);
    expect(blocked).toHaveBeenCalledWith(
      expect.objectContaining({ content: 'replies:settings.entertainment_cooldown' }),
    );
    await runGay(middleware, 'u-2');
    await runGay(createDispatchMiddleware(configured));
    expect(dispatchers.executeCommand).toHaveBeenCalledTimes(3);
  });

  it('runs the rest of the chain even when the autocomplete arm did nothing useful', async () => {
    // `executeAutocomplete` never rejects by contract; this pins the
    // other half — that dispatch does not short-circuit the chain.
    const { nextCalls } = await run(buildAutocompleteInteraction({ commandName: 'ghost' }));

    expect(nextCalls).toBe(1);
  });

  it('claims an autocomplete interaction before the reply fallback can', async () => {
    // `isRepliable` is forced true so the fallback arm is genuinely
    // reachable: with it false the assertion would hold even if the
    // autocomplete branch were deleted, which is what makes branch
    // *order* — the thing middlewares.ts calls load-bearing — the
    // property actually under test here.
    const reply = vi.fn();
    const interaction = {
      ...buildAutocompleteInteraction({}),
      isAutocomplete: () => true,
      isRepliable: () => true,
      reply,
    };

    await run(interaction);

    expect(dispatchers.executeAutocomplete).toHaveBeenCalledTimes(1);
    // Replying is not merely unwanted here; Discord rejects it, and the
    // rejection would escape to the bridge.
    expect(reply).not.toHaveBeenCalled();
  });

  it('falls back to the unsupported-type reply for a repliable interaction it cannot route', async () => {
    // The other side of the same branch order: the fallback still fires
    // for an interaction no dispatcher claims.
    const reply = vi.fn();
    const interaction = {
      isAutocomplete: () => false,
      isChatInputCommand: () => false,
      isContextMenuCommand: () => false,
      isModalSubmit: () => false,
      isButton: () => false,
      isStringSelectMenu: () => false,
      isChannelSelectMenu: () => false,
      isRoleSelectMenu: () => false,
      isRepliable: () => true,
      reply,
    };

    await run(interaction);

    expect(reply).toHaveBeenCalledTimes(1);
    expect(dispatchers.executeAutocomplete).not.toHaveBeenCalled();
    expect(dispatchers.executeCommand).not.toHaveBeenCalled();
  });

  it.each([
    ['a button', () => buildButtonInteraction({ customId: 'x|1' }), 'executeButton'],
    ['a modal submission', () => buildModalSubmitInteraction({ customId: 'x|1' }), 'executeModal'],
    [
      'a string select menu',
      () => buildStringSelectInteraction({ customId: 'x|1', values: ['a'] }),
      'executeSSM',
    ],
    ['a channel select menu', () => selectMenuOf('channel'), 'executeSSM'],
    ['a role select menu', () => selectMenuOf('role'), 'executeSSM'],
  ] as const)(
    'routes %s to its own dispatcher and runs the rest of the chain',
    async (_name, build, target) => {
      const interaction = build();

      const { nextCalls } = await run(interaction);

      expect(dispatchers[target]).toHaveBeenCalledExactlyOnceWith(interaction, bot);
      for (const [name, spy] of Object.entries(dispatchers))
        if (name !== target) expect(spy).not.toHaveBeenCalled();
      expect(nextCalls).toBe(1);
    },
  );

  describe('with a disabled feature', () => {
    const disabledBot = (settings: unknown) =>
      buildFakeBot({
        commandHandlers: new Map(),
        guildSettings: { isEnabled: () => false, get: () => settings },
      }).bot;
    const runWith = async (configured: ReturnType<typeof disabledBot>, interaction: unknown) => {
      const next = vi.fn();
      await createDispatchMiddleware(configured).run(
        { interaction, state: new Map() } as unknown as InteractionContext,
        next,
      );
      return next;
    };
    const create = () =>
      buildChatInputInteraction({
        commandName: 'giveaway',
        subcommand: 'create',
        guildId: 'guild-1',
      });

    it('answers a typing member with no suggestions instead of a reply', async () => {
      const interaction = buildAutocompleteInteraction({
        commandName: 'giveaway',
        subcommand: 'create',
        guildId: 'guild-1',
      });
      const respond = vi.spyOn(interaction, 'respond');
      const next = await runWith(disabledBot({}), interaction);
      expect(respond).toHaveBeenCalledExactlyOnceWith([]);
      expect(dispatchers.executeAutocomplete).not.toHaveBeenCalled();
      expect(next).toHaveBeenCalledOnce();
    });

    it('says settings are unavailable when the server has none', async () => {
      const interaction = create();
      const reply = vi.spyOn(interaction, 'reply');
      await runWith(disabledBot(undefined), interaction);
      expect(reply).toHaveBeenCalledExactlyOnceWith({
        content: 'replies:settings.unavailable',
        flags: MessageFlags.Ephemeral,
      });
    });

    it('stays silent for an interaction that cannot be replied to', async () => {
      const interaction = create();
      Object.assign(interaction, { isRepliable: () => false });
      const reply = vi.spyOn(interaction, 'reply');
      const next = await runWith(disabledBot({}), interaction);
      expect(reply).not.toHaveBeenCalled();
      expect(dispatchers.executeCommand).not.toHaveBeenCalled();
      expect(next).toHaveBeenCalledOnce();
    });

    it('resolves a context menu command through its registered handler', async () => {
      const interaction = {
        ...buildChatInputInteraction({ guildId: 'guild-1' }),
        isChatInputCommand: () => false,
        isContextMenuCommand: () => true,
        isAutocomplete: () => false,
        commandName: 'Get avatar',
      };
      const lookup = vi.fn(() => ({ config: { name: 'vote' } }));
      const configured = buildFakeBot({
        commandHandlers: { get: lookup },
        guildSettings: { isEnabled: () => true, get: () => ({}) },
      }).bot;
      await runWith(configured, interaction);
      expect(lookup).toHaveBeenCalledWith('Get avatar');
      expect(dispatchers.executeCommand).toHaveBeenCalledOnce();
    });
  });

  it('does not reply to a blocked entertainment command that cannot be replied to', async () => {
    const configured = buildFakeBot({
      commandHandlers: new Map(),
      guildSettings: {
        isEnabled: () => true,
        get: () => ({
          settings: { entertainment: { gay: { enabled: false, cooldownSeconds: 0 } } },
        }),
      },
    }).bot;
    const interaction = buildChatInputInteraction({
      commandName: 'fun',
      subcommand: 'gay',
      guildId: 'guild-1',
    });
    Object.assign(interaction, { isRepliable: () => false });
    const reply = vi.spyOn(interaction, 'reply');
    const next = vi.fn();
    await createDispatchMiddleware(configured).run(
      { interaction, state: new Map() } as unknown as InteractionContext,
      next,
    );
    expect(reply).not.toHaveBeenCalled();
    expect(dispatchers.executeCommand).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledOnce();
  });

  it('skips the unsupported-type reply when the interaction cannot be replied to', async () => {
    const reply = vi.fn();
    const { nextCalls } = await run({
      isAutocomplete: () => false,
      isChatInputCommand: () => false,
      isContextMenuCommand: () => false,
      isModalSubmit: () => false,
      isButton: () => false,
      isStringSelectMenu: () => false,
      isChannelSelectMenu: () => false,
      isRoleSelectMenu: () => false,
      isRepliable: () => false,
      reply,
    });
    expect(reply).not.toHaveBeenCalled();
    expect(nextCalls).toBe(1);
  });
});
