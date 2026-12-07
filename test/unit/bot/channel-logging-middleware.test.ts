/**
 * Characterisation + behaviour test for the channel-logging middleware.
 *
 * Pins the load-bearing contract the suppression path upholds via
 * {@link PermissionRankPolicy}: a command in a channel above
 * the `channel_logging` rank ceiling is kept OUT of the debug feed
 * (`sendChannelLog` not called), but the durable guild audit-log line
 * (`logGuildEvent`) ALWAYS fires — even for a suppressed channel and even
 * when the dispatched handler threw (the try/finally invariant).
 */
/* eslint-disable import-x/first */
import * as path from 'node:path';

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Colors } from 'discord.js';

// `middlewares.ts` imports the interaction dispatchers (`@cmd` etc.), whose
// barrels transitively load the generated handler registry. Stub them so the
// test does not boot the entire command surface just to exercise logging.
import { barrelStubs } from '../../fixtures/handler-barrel-stubs';

vi.mock('@cmd', () => barrelStubs.cmd);
vi.mock('@button', () => barrelStubs.button);
vi.mock('@modal', () => barrelStubs.modal);
vi.mock('@select-menu', () => barrelStubs.selectMenu);

// Mock the two log sinks the middleware drives; keep `ancestorChannelIdsOf`
// real so the parent → category ancestry walk is exercised, not stubbed.
vi.mock('@core/logger', async (importOriginal) => ({
  ...((await importOriginal()) as Record<string, unknown>),
  logGuildEvent: vi.fn(),
}));
vi.mock('../../../src/infra/discord', async (importOriginal) => ({
  ...((await importOriginal()) as Record<string, unknown>),
  sendChannelLog: vi.fn(),
}));

import { logGuildEvent } from '@core/logger';
import { sendChannelLog } from '../../../src/infra/discord';
import { createChannelLoggingMiddleware } from '../../../src/bot/middlewares';
import { createPermissionRankPolicy } from '../../../src/core/plugin';
import { createDefaultTranslator, type Translator } from '../../../src/core/i18n';
import type { InteractionContext } from '../../../src/core/plugin';
import { buildFakeBot } from '../../fixtures/discord/bot-fake';
import { expectV2Payload, texts, topLevel } from '../../helpers/v2-message';

const createdTimestamp = Date.UTC(2026, 9, 13, 6, 0, 0);
let translator: Translator;

const fakeBot = (botTranslator: Translator | undefined = translator) =>
  buildFakeBot({
    translator: botTranslator,
    getGuildInfo: () => ({ channels: { debug: { id: 'debug-channel' } } }),
  });

/** Every type guard the audit line consults, all answering `false`. */
const NOT_A = {
  isChatInputCommand: () => false,
  isContextMenuCommand: () => false,
  isButton: () => false,
  isModalSubmit: () => false,
  isStringSelectMenu: () => false,
  isChannelSelectMenu: () => false,
  isRoleSelectMenu: () => false,
  isAutocomplete: () => false,
};

const interactionCtx = (channelId: string): InteractionContext =>
  ({
    state: new Map(),
    interaction: {
      ...NOT_A,
      isChatInputCommand: () => true,
      channelId,
      guildId: 'g1',
      channel: { parentId: null },
      commandName: 'ping',
      options: {
        getSubcommandGroup: () => null,
        getSubcommand: () => null,
      },
      createdTimestamp,
      user: { id: 'u1', displayName: 'User' },
      guild: { id: 'g1', name: 'Guild', channels: { cache: { get: () => ({ name: channelId }) } } },
    },
  }) as unknown as InteractionContext;

/** Runs the middleware once and returns the logger the bot carried. */
const run = async (channelId: string): Promise<unknown> => {
  const policy = createPermissionRankPolicy({ g1: { channels: { private: 1 } } });
  const { bot, logger } = fakeBot();
  await createChannelLoggingMiddleware(bot, { policy }).run(
    interactionCtx(channelId),
    async () => undefined,
  );
  return logger;
};

/** Text of the first debug-channel log message. */
const logText = (): string =>
  texts(
    topLevel(vi.mocked(sendChannelLog).mock.calls[0]![2] as Parameters<typeof topLevel>[0]),
  ).join('\n');

describe('channel-logging middleware', () => {
  beforeAll(async () => {
    translator = await createDefaultTranslator({
      localesDir: path.resolve(__dirname, '../../../src/i18n/locales'),
    });
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('logs a command in a rank-0 channel to the debug feed AND the guild audit log', async () => {
    const botLogger = await run('public');
    expect(sendChannelLog).toHaveBeenCalledTimes(1);
    const [logger, channel, message] = vi.mocked(sendChannelLog).mock.calls[0]!;
    expect(logger).toBe(botLogger);
    expect(channel).toEqual({ id: 'debug-channel' });
    // One compact V2 container that names the user and channel without pinging.
    const payload = message as Parameters<typeof expectV2Payload>[0] & {
      allowedMentions?: unknown;
    };
    expect(payload.allowedMentions).toEqual({ parse: [] });
    const [container] = expectV2Payload(payload);
    expect(container?.accent_color).toBe(Colors.Blurple);
    expect(texts([container!])).toEqual([
      [
        '**/ping**',
        '使用者 <@u1> · 頻道 <#public>',
        `-# 執行時間 <t:${Math.floor(createdTimestamp / 1000)}:f>`,
      ].join('\n'),
    ]);
    expect(logGuildEvent).toHaveBeenCalledTimes(1);
    expect(logGuildEvent).toHaveBeenCalledWith(
      botLogger,
      'g1',
      'interaction_create',
      { kind: 'chat_input', feature: 'cmd:/ping', userId: 'u1', channelId: 'public' },
      'Guild',
    );
  });

  it.each([
    { group: null, subcommand: 'status', title: '/archive status' },
    { group: 'whitelist', subcommand: 'add', title: '/ai whitelist add' },
  ])('includes the complete slash-command path: $title', async ({ group, subcommand, title }) => {
    const policy = createPermissionRankPolicy({});
    const ctx = interactionCtx('public');
    Object.assign(ctx.interaction, {
      commandName: group === null ? 'archive' : 'ai',
      options: {
        getSubcommandGroup: () => group,
        getSubcommand: () => subcommand,
        data: [{ name: 'private_value', value: 'must-not-be-logged' }],
      },
    });
    await createChannelLoggingMiddleware(fakeBot().bot, { policy }).run(ctx, async () => undefined);
    const text = logText();
    expect(text.split('\n')[0]).toBe(`**${title}**`);
    expect(text).not.toContain('must-not-be-logged');
  });

  it.each([
    { locale: 'zh-TW', user: '使用者', channel: '頻道', time: '執行時間' },
    { locale: 'en', user: 'User', channel: 'Channel', time: 'Executed at' },
  ] as const)('uses the bot display language: $locale', async ({ locale, user, channel, time }) => {
    const localized = await createDefaultTranslator({
      localesDir: path.resolve(__dirname, '../../../src/i18n/locales'),
      fallbackLocale: locale,
    });
    const policy = createPermissionRankPolicy({});
    await createChannelLoggingMiddleware(fakeBot(localized).bot, { policy }).run(
      interactionCtx('public'),
      async () => undefined,
    );
    const [, people, when] = logText().split('\n');
    expect(people).toBe(`${user} <@u1> · ${channel} <#public>`);
    expect(when?.startsWith(`-# ${time} <t:`)).toBe(true);
  });

  it('logs context-menu commands without slash syntax or slash-command option access', async () => {
    const policy = createPermissionRankPolicy({});
    const ctx = interactionCtx('public');
    Object.assign(ctx.interaction, {
      isChatInputCommand: () => false,
      isContextMenuCommand: () => true,
      commandName: 'Get avatar',
      options: undefined,
    });
    await createChannelLoggingMiddleware(fakeBot().bot, { policy }).run(ctx, async () => undefined);
    expect(logText().split('\n')[0]).toBe('**Get avatar**');
    expect(logGuildEvent).toHaveBeenCalledTimes(1);
  });

  it.each([
    { guard: 'isButton', kind: 'button', feature: 'btn:giveaway' },
    { guard: 'isModalSubmit', kind: 'modal', feature: 'modal:giveaway' },
    { guard: 'isStringSelectMenu', kind: 'string_select', feature: 'select:giveaway' },
    { guard: 'isChannelSelectMenu', kind: 'channel_select', feature: 'select:giveaway' },
    { guard: 'isRoleSelectMenu', kind: 'role_select', feature: 'select:giveaway' },
  ] as const)(
    'audits a $kind by its custom-ID prefix without a debug card',
    async ({ guard, kind, feature }) => {
      const ctx = interactionCtx('public');
      Object.assign(ctx.interaction, {
        ...NOT_A,
        [guard]: () => true,
        customId: 'giveaway|join|42',
      });
      const { bot, logger } = fakeBot();
      await createChannelLoggingMiddleware(bot, { policy: createPermissionRankPolicy({}) }).run(
        ctx,
        async () => undefined,
      );
      expect(sendChannelLog).not.toHaveBeenCalled();
      expect(logGuildEvent).toHaveBeenCalledWith(
        logger,
        'g1',
        'interaction_create',
        { kind, feature, userId: 'u1', channelId: 'public' },
        'Guild',
      );
    },
  );

  it('audits a context-menu command by its name', async () => {
    const ctx = interactionCtx('public');
    Object.assign(ctx.interaction, {
      isChatInputCommand: () => false,
      isContextMenuCommand: () => true,
      commandName: 'Get avatar',
    });
    await createChannelLoggingMiddleware(fakeBot().bot, {
      policy: createPermissionRankPolicy({}),
    }).run(ctx, async () => undefined);
    expect(logGuildEvent).toHaveBeenCalledWith(
      expect.anything(),
      'g1',
      'interaction_create',
      expect.objectContaining({ kind: 'context_menu', feature: 'ctx:Get avatar' }),
      'Guild',
    );
  });

  it('does not log autocomplete', async () => {
    const policy = createPermissionRankPolicy({});
    const ctx = interactionCtx('public');
    Object.assign(ctx.interaction, { ...NOT_A, isAutocomplete: () => true });
    const { bot, logger } = fakeBot();
    await createChannelLoggingMiddleware(bot, { policy }).run(ctx, async () => undefined);
    expect(sendChannelLog).not.toHaveBeenCalled();
    expect(logGuildEvent).not.toHaveBeenCalled();
    expect(logger.info).not.toHaveBeenCalled();
  });

  it('counts a served guild interaction as a use of its feature by the member', async () => {
    const usageRecorder = { record: vi.fn(), recordMessage: vi.fn() };
    const { bot } = buildFakeBot({
      translator,
      usageRecorder,
      getGuildInfo: () => ({ channels: { debug: { id: 'debug-channel' } } }),
    });
    const middleware = createChannelLoggingMiddleware(bot, {
      policy: createPermissionRankPolicy({}),
    });
    await middleware.run(interactionCtx('public'), async () => undefined);
    expect(usageRecorder.record).toHaveBeenCalledExactlyOnceWith('g1', 'cmd:/ping', 'u1');

    const refused = interactionCtx('public');
    refused.state.set('usage.refused', true);
    await middleware.run(refused, async () => undefined);
    const dm = interactionCtx('dm');
    Object.assign(dm.interaction, { guildId: null, guild: null });
    await middleware.run(dm, async () => undefined);
    expect(usageRecorder.record).toHaveBeenCalledOnce();
  });

  it('audits a direct-message command on the bot logger without a debug card', async () => {
    const policy = createPermissionRankPolicy({});
    const ctx = interactionCtx('dm');
    Object.assign(ctx.interaction, { guildId: null, guild: null });
    const { bot, logger } = fakeBot();
    await createChannelLoggingMiddleware(bot, { policy }).run(ctx, async () => undefined);
    expect(sendChannelLog).not.toHaveBeenCalled();
    expect(logGuildEvent).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledWith(
      {
        eventType: 'INTERACTION_CREATE',
        kind: 'chat_input',
        feature: 'cmd:/ping',
        userId: 'u1',
        channelId: 'dm',
      },
      'INTERACTION_CREATE',
    );
  });

  it('suppresses the debug feed for a channel above the channel_logging ceiling, but still writes the audit log', async () => {
    await run('private');
    expect(sendChannelLog).not.toHaveBeenCalled();
    expect(logGuildEvent).toHaveBeenCalledTimes(1);
  });

  it('suppresses the debug feed for a thread nested under a private category (full ancestry)', async () => {
    const policy = createPermissionRankPolicy({ g1: { channels: { cat: 1 } } });
    const middleware = createChannelLoggingMiddleware(fakeBot().bot, { policy });
    // command in thread 'th' → channel 'ch-cat' (unlisted) → category 'cat' (rank 1);
    // the cache resolves the intermediate channel so the walk reaches the category.
    const ctx = {
      state: new Map(),
      interaction: {
        ...NOT_A,
        isChatInputCommand: () => true,
        channelId: 'th',
        guildId: 'g1',
        channel: { parentId: 'ch-cat' },
        commandName: 'ping',
        options: { getSubcommandGroup: () => null, getSubcommand: () => null },
        user: { displayName: 'User' },
        guild: {
          id: 'g1',
          name: 'Guild',
          channels: {
            cache: { get: (id: string) => (id === 'ch-cat' ? { parentId: 'cat' } : { name: id }) },
          },
        },
      },
    } as unknown as InteractionContext;
    await middleware.run(ctx, async () => undefined);
    expect(sendChannelLog).not.toHaveBeenCalled();
    expect(logGuildEvent).toHaveBeenCalledTimes(1);
  });

  it('still writes the guild audit log when the dispatched handler throws, then re-throws (try/finally)', async () => {
    const policy = createPermissionRankPolicy({ g1: { channels: { private: 1 } } });
    const middleware = createChannelLoggingMiddleware(fakeBot().bot, { policy });
    await expect(
      middleware.run(interactionCtx('public'), async () => {
        throw new Error('dispatch failed');
      }),
    ).rejects.toThrow('dispatch failed');
    // The audit line must land even though dispatch crashed — it is in `finally`.
    expect(logGuildEvent).toHaveBeenCalledTimes(1);
    expect(sendChannelLog).toHaveBeenCalledTimes(1);
    expect(logText().split('\n')[0]).toBe('**/ping**');
  });

  it('keeps the debug feed quiet when the server switched channel logging off, but still audits', async () => {
    const isEnabled = vi.fn(() => false);
    const { bot } = buildFakeBot({
      translator,
      getGuildInfo: () => ({ channels: { debug: { id: 'debug-channel' } } }),
      guildSettings: { isEnabled },
    });
    await createChannelLoggingMiddleware(bot, { policy: createPermissionRankPolicy({}) }).run(
      interactionCtx('public'),
      async () => undefined,
    );
    expect(isEnabled).toHaveBeenCalledWith('g1', 'channel_logging', 'public', expect.anything());
    expect(sendChannelLog).not.toHaveBeenCalled();
    expect(logGuildEvent).toHaveBeenCalledTimes(1);
  });

  it('logs to the debug feed when the server leaves channel logging on', async () => {
    const { bot } = buildFakeBot({
      translator,
      getGuildInfo: () => ({ channels: { debug: { id: 'debug-channel' } } }),
      guildSettings: { isEnabled: () => true },
    });
    await createChannelLoggingMiddleware(bot, { policy: createPermissionRankPolicy({}) }).run(
      interactionCtx('public'),
      async () => undefined,
    );
    expect(sendChannelLog).toHaveBeenCalledTimes(1);
  });

  it('records ids only, never display or channel names', async () => {
    await createChannelLoggingMiddleware(fakeBot().bot, {
      policy: createPermissionRankPolicy({}),
    }).run(interactionCtx('public'), async () => undefined);
    const details = vi.mocked(logGuildEvent).mock.calls[0]?.[3];
    expect(details).not.toHaveProperty('user');
    expect(details).not.toHaveProperty('channel');
    expect(JSON.stringify(details)).not.toContain('User');
  });
});
