/**
 * `/vote timeout` punishments enforced at the event bridge: message bans delete
 * new messages anywhere in the guild before plugin fan-out, every
 * punishment refuses the member's interactions with this bot, and both
 * compose with thread moderation.
 */
import { Events, MessageFlags } from 'discord.js';
import type { ClientEvents } from 'discord.js';
import { describe, expect, it, vi } from 'vitest';

import { MemberPunishments } from '../../../src/application/moderation-vote/member-punishments';
import { ClientEventBridge } from '../../../src/bot/client-event-bridge';
import { PunishmentGate } from '../../../src/bot/punishment-gate';
import { ThreadModeration } from '../../../src/bot/thread-moderation';
import { TOKENS } from '../../../src/bot/tokens';
import { createContainer } from '../../../src/core/ioc';
import type { InteractionRouter, PluginHost } from '../../../src/core/plugin';
import { ok } from '../../../src/core/result';
import { systemClock } from '../../../src/core/time';
import { areAutoRepliesSuppressed } from '../../../src/infra/discord/suppressed-auto-replies';
import { echoTranslator, spyLogger } from '../../fixtures/runtime';
import { buildFakeClient } from '../../fixtures/discord/client-builder';

const GUILD = 'g1';
const TARGET = 'target';
const ADMIN = 'admin';
const NOW = 1_000_000;

const setup = (options: { threadModeration?: boolean } = {}) => {
  let now = NOW;
  const punishments = new MemberPunishments(() => now);
  const logger = spyLogger();
  const listeners = new Map<string, Array<(...args: unknown[]) => unknown>>();
  const client = buildFakeClient({
    on: (event: string, fn: (...args: unknown[]) => unknown) => {
      listeners.set(event, [...(listeners.get(event) ?? []), fn]);
      return client;
    },
    off: () => client,
  });
  const fire = async (event: keyof ClientEvents, ...args: unknown[]): Promise<void> => {
    for (const fn of listeners.get(event) ?? []) await fn(...args);
  };
  const emit = vi.fn(async () => {});
  const host = {
    getEventDispatcher: () => ({
      subscribedEvents: () => [Events.MessageCreate, Events.MessageUpdate],
      emit,
    }),
  } as unknown as PluginHost;
  const dispatch = vi.fn(async () => {});
  const container = createContainer();
  container.registerSingleton(TOKENS.Logger, () => logger);
  container.registerSingleton(TOKENS.Clock, () => systemClock);
  container.registerSingleton(TOKENS.Translator, () => echoTranslator());
  const isAdmin = (userId: string): boolean => userId === ADMIN;
  const isBlocked = vi.fn(async () => ok(true));
  new ClientEventBridge(client, logger).attach({
    container,
    host,
    router: { dispatch } as unknown as InteractionRouter,
    guildInfo: () => new Map(),
    punishments: new PunishmentGate({
      punishments,
      logger,
      translator: echoTranslator(),
      isAdmin,
    }),
    ...(options.threadModeration
      ? {
          moderation: new ThreadModeration({
            botId: 'bot',
            logger,
            translator: echoTranslator(),
            isAdmin,
            getRepo: () => ({
              isBlocked,
              recordMessageSource: async () => ok(undefined),
              findMessageSource: async () => ok(undefined),
            }),
          }),
        }
      : {}),
  });
  const message = (author = TARGET, guildId = GUILD, bot = false) => ({
    id: 'm1',
    guildId,
    partial: false,
    channel: { id: 'thread', ownerId: 'owner', isThread: () => true },
    author: { id: author, bot },
    delete: vi.fn(async () => {}),
  });
  const interaction = (user = TARGET, guildId = GUILD, autocomplete = false) => ({
    guildId,
    channelId: 'thread',
    channel: { id: 'thread', ownerId: 'owner', isThread: () => true },
    user: { id: user, bot: false },
    isAutocomplete: () => autocomplete,
    isRepliable: () => !autocomplete,
    reply: vi.fn(async () => {}),
    respond: vi.fn(async () => {}),
  });
  const advance = (ms: number): void => {
    now += ms;
  };
  return { punishments, logger, fire, emit, dispatch, isBlocked, message, interaction, advance };
};

const ban = (
  h: ReturnType<typeof setup>,
  mode: 'timeout' | 'message_ban' = 'message_ban',
  userId = TARGET,
): void => h.punishments.add({ guildId: GUILD, userId, mode, until: NOW + 60_000 });

describe('punishment gate: messages', () => {
  it('deletes a message-banned member’s messages anywhere in the guild before plugins see them', async () => {
    const h = setup();
    ban(h);
    const sent = h.message();
    await h.fire(Events.MessageCreate, sent);
    expect(sent.delete).toHaveBeenCalledOnce();
    expect(areAutoRepliesSuppressed(sent as never)).toBe(true);
    expect(h.emit).not.toHaveBeenCalled();
  });

  it('leaves other members, other guilds, bots and bot admins alone', async () => {
    const h = setup();
    ban(h);
    ban(h, 'message_ban', ADMIN);
    const others = [
      h.message('someone'),
      h.message(TARGET, 'g2'),
      h.message(TARGET, GUILD, true),
      h.message(ADMIN),
    ];
    for (const sent of others) await h.fire(Events.MessageCreate, sent);
    for (const sent of others) expect(sent.delete).not.toHaveBeenCalled();
    expect(h.emit).toHaveBeenCalledTimes(others.length);
  });

  it('stops deleting once the punishment expires', async () => {
    const h = setup();
    ban(h);
    h.advance(60_000);
    const sent = h.message();
    await h.fire(Events.MessageCreate, sent);
    expect(sent.delete).not.toHaveBeenCalled();
    expect(h.emit).toHaveBeenCalledWith(Events.MessageCreate, sent);
    expect(h.punishments.isEmpty()).toBe(true);
  });

  it('never deletes messages of a timed-out member, whom Discord already silences', async () => {
    const h = setup();
    ban(h, 'timeout');
    const sent = h.message();
    await h.fire(Events.MessageCreate, sent);
    expect(sent.delete).not.toHaveBeenCalled();
  });

  it('withholds edits from plugins without deleting them', async () => {
    const h = setup();
    ban(h);
    const after = h.message();
    await h.fire(Events.MessageUpdate, h.message(), after);
    expect(after.delete).not.toHaveBeenCalled();
    expect(h.emit).not.toHaveBeenCalled();
  });

  it('treats an already deleted message as handled and logs other failures', async () => {
    const h = setup();
    ban(h);
    const gone = h.message();
    gone.delete.mockRejectedValue(Object.assign(new Error('Unknown Message'), { code: 10008 }));
    await h.fire(Events.MessageCreate, gone);
    expect(h.logger.error).not.toHaveBeenCalled();
    const denied = h.message();
    denied.delete.mockRejectedValue(new Error('Missing Permissions'));
    await h.fire(Events.MessageCreate, denied);
    expect(h.logger.error).toHaveBeenCalledOnce();
    expect(h.emit).not.toHaveBeenCalled();
  });

  it('deletes once and skips the thread lookup when both gates apply', async () => {
    const h = setup({ threadModeration: true });
    ban(h);
    const sent = h.message();
    await h.fire(Events.MessageCreate, sent);
    expect(sent.delete).toHaveBeenCalledOnce();
    expect(h.isBlocked).not.toHaveBeenCalled();
    // Without a punishment, thread moderation still decides.
    const other = h.message('someone');
    await h.fire(Events.MessageCreate, other);
    expect(h.isBlocked).toHaveBeenCalledOnce();
    expect(other.delete).toHaveBeenCalledOnce();
  });
});

describe('punishment gate: interactions', () => {
  it.each(['timeout', 'message_ban'] as const)(
    'refuses a punished member privately under a %s',
    async (mode) => {
      const h = setup();
      ban(h, mode);
      const target = h.interaction();
      await h.fire(Events.InteractionCreate, target);
      expect(target.reply).toHaveBeenCalledWith({
        content: 'replies:ban_user.restricted',
        flags: MessageFlags.Ephemeral,
        allowedMentions: { parse: [] },
      });
      expect(h.dispatch).not.toHaveBeenCalled();
    },
  );

  it('answers autocomplete with no choices', async () => {
    const h = setup();
    ban(h);
    const target = h.interaction(TARGET, GUILD, true);
    await h.fire(Events.InteractionCreate, target);
    expect(target.respond).toHaveBeenCalledWith([]);
    expect(h.dispatch).not.toHaveBeenCalled();
  });

  it('dispatches other guilds, bot admins and expired punishments', async () => {
    const h = setup();
    ban(h);
    ban(h, 'timeout', ADMIN);
    await h.fire(Events.InteractionCreate, h.interaction(TARGET, 'g2'));
    await h.fire(Events.InteractionCreate, h.interaction(ADMIN));
    h.advance(60_000);
    await h.fire(Events.InteractionCreate, h.interaction());
    expect(h.dispatch).toHaveBeenCalledTimes(3);
  });
});
