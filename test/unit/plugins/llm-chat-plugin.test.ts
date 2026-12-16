import type { Message } from 'discord.js';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DEFAULT_RATE_LIMIT } from '../../../src/application/ai/policy';
import { TOKENS } from '../../../src/bot/tokens';
import { DatabaseError, LlmProviderError } from '../../../src/core/errors';
import { createContainer } from '../../../src/core/ioc';
import { NOOP_USAGE_RECORDER } from '../../../src/application/usage';
import { err, ok } from '../../../src/core/result';
import { JobManager } from '../../../src/core/scheduling';
import { DefaultModelResolver, LLMService } from '../../../src/infra/llm';
import type { Repos } from '../../../src/persistence/repositories';
import { createLlmChatPlugin } from '../../../src/plugins/llm-chat';
import { buildMessage } from '../../fixtures/discord/message-builder';
import { buildPluginContext, spyLogger } from '../../fixtures/runtime';

afterEach(() => vi.restoreAllMocks());

const NO_MENTIONS = { parse: [] };
const storedDoc = {
  userId: 'member-1',
  provider: 'xai',
  model: 'grok-test',
  temperature: 0.5,
  system_prompt: 'Be brief',
  web_search: false,
};

interface FixtureOptions {
  readonly userDoc?: unknown;
  readonly findResult?: unknown;
  readonly windowCount?: number;
  readonly noRepos?: boolean;
  readonly noRecorder?: boolean;
}

const setup = async (options: FixtureOptions = {}) => {
  const logger = spyLogger();
  const findByUserId = vi.fn(
    async () => options.findResult ?? ok('userDoc' in options ? options.userDoc : storedDoc),
  );
  const repos = {
    aiUsage: {
      record: vi.fn(async () => ok(undefined)),
      windowSince: vi.fn(async () => ok({ count: options.windowCount ?? 0 })),
    },
    userApiSetting: { findByUserId },
  } as unknown as Repos;
  const jobs = new Map();
  const container = createContainer();
  const usage = { ...NOOP_USAGE_RECORDER, record: vi.fn() };
  container.registerSingleton(TOKENS.UsageRecorder, () => usage);
  container.registerSingleton(TOKENS.Env, () => ({}) as never);
  container.registerSingleton(TOKENS.Logger, () => logger);
  container.registerSingleton(TOKENS.JobMap, () => jobs);
  container.registerSingleton(TOKENS.GuildRegistry, () => ({
    getRepos: () => (options.noRepos ? undefined : repos),
    getChannel: () => undefined,
    getRole: () => undefined,
    listGuildIds: () => ['guild-1'],
  }));
  const context = buildPluginContext({
    logger,
    resolve: container.resolve.bind(container),
    registerInstance: (token, instance) => container.registerSingleton(token, () => instance),
  });
  const recordReply = vi.fn();
  const plugin = createLlmChatPlugin({
    clientId: 'bot-1',
    policy: { rateLimit: DEFAULT_RATE_LIMIT },
    isAdmin: () => false,
    ...(options.noRecorder ? {} : { replies: { recordReply } }),
  });
  await plugin.init?.(context);
  const handler = plugin.events!.messageCreate!;
  const chat = vi
    .spyOn(LLMService.prototype, 'chat')
    .mockResolvedValue(ok({ content: 'Reply', usage: null }));
  const build = (fields: Record<string, unknown> = {}) => {
    const placeholder = {
      id: 'ph-1',
      edit: vi.fn(async () => placeholder),
      channel: { isSendable: () => true, send: vi.fn(async () => ({ id: 'ph-fallback' })) },
    };
    const send = vi.fn(async (_payload: unknown) => ({ id: `extra-${send.mock.calls.length}` }));
    const reply = vi.fn(async (_payload: unknown) => placeholder);
    const message = buildMessage({
      author: { id: 'member-1', bot: false },
      guildId: 'guild-1',
      channelId: 'channel-1',
      content: '<@bot-1> hello',
      reference: null,
      mentions: { has: () => true },
      channel: { isSendable: () => true, send },
      reply,
      ...fields,
    });
    return { message, reply, placeholder, send };
  };
  return {
    plugin,
    context,
    logger,
    repos,
    jobs,
    findByUserId,
    chat,
    build,
    usage,
    recordReply,
    dispatch: (message: Message) => handler(context, message as never),
  };
};

describe('llm-chat lifecycle', () => {
  it('publishes the model catalog and default resolver, and refreshes defaults on ready', async () => {
    const refresh = vi
      .spyOn(DefaultModelResolver.prototype, 'refresh')
      .mockResolvedValue(undefined);
    const scheduleRecurring = vi
      .spyOn(JobManager.prototype, 'scheduleRecurring')
      .mockImplementation((() => ({})) as never);
    const { plugin, context } = await setup();
    expect(context.resolve(TOKENS.ModelCatalog)).toBeDefined();
    expect(context.resolve(TOKENS.DefaultModelResolver)).toBeInstanceOf(DefaultModelResolver);

    await plugin.onReady?.(context as never);
    expect(refresh).toHaveBeenCalledOnce();
    expect(scheduleRecurring).toHaveBeenCalledWith(
      'llm-chat:refresh-default-models',
      '0 4 * * 1',
      expect.any(Function),
    );
    const job = scheduleRecurring.mock.calls[0]![2] as () => Promise<unknown>;
    await job();
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it('logs a failed default-model refresh instead of rejecting', async () => {
    const failure = new Error('catalog down');
    vi.spyOn(DefaultModelResolver.prototype, 'refresh').mockRejectedValue(failure);
    const scheduleRecurring = vi
      .spyOn(JobManager.prototype, 'scheduleRecurring')
      .mockImplementation((() => ({})) as never);
    const { plugin, context, logger } = await setup();
    await plugin.onReady?.(context as never);
    await vi.waitFor(() => expect(logger.error).toHaveBeenCalledTimes(1));
    await (scheduleRecurring.mock.calls[0]![2] as () => Promise<unknown>)();
    expect(logger.error).toHaveBeenCalledTimes(2);
    expect(logger.error).toHaveBeenCalledWith({ err: failure }, 'errorLogger');
  });

  it('does nothing on ready when init never ran', async () => {
    const scheduleRecurring = vi.spyOn(JobManager.prototype, 'scheduleRecurring');
    const plugin = createLlmChatPlugin({
      clientId: 'bot-1',
      policy: { rateLimit: DEFAULT_RATE_LIMIT },
      isAdmin: () => false,
    });
    await plugin.onReady?.(buildPluginContext() as never);
    expect(scheduleRecurring).not.toHaveBeenCalled();
  });
});

describe('llm-chat message gating', () => {
  it('ignores bot authors, direct messages and guilds without repositories', async () => {
    const { build, dispatch, findByUserId, chat } = await setup();
    await dispatch(build({ author: { id: 'b', bot: true } }).message);
    await dispatch(build({ guildId: null }).message);
    expect(findByUserId).not.toHaveBeenCalled();
    const missing = await setup({ noRepos: true });
    await missing.dispatch(missing.build().message);
    expect(missing.findByUserId).not.toHaveBeenCalled();
    expect(chat).not.toHaveBeenCalled();
  });

  it('stays silent for members who are not whitelisted', async () => {
    for (const userDoc of [undefined, null]) {
      const { build, dispatch, chat } = await setup({ userDoc });
      const request = build();
      await dispatch(request.message);
      expect(request.reply).not.toHaveBeenCalled();
      expect(chat).not.toHaveBeenCalled();
    }
  });

  it('rethrows a settings lookup failure to the dispatcher', async () => {
    const failure = new DatabaseError({
      code: 'DATABASE_UNKNOWN',
      messageKey: 'errors:db.query_failed',
      context: { operation: 'find' },
    });
    const { build, dispatch, chat } = await setup({ findResult: err(failure) });
    await expect(dispatch(build().message)).rejects.toBe(failure);
    expect(chat).not.toHaveBeenCalled();
  });

  it('ignores a reply that is not mentioned and has no usable reference', async () => {
    const { build, dispatch, chat } = await setup();
    const unreferenced = build({ mentions: { has: () => false }, content: 'hi' });
    await dispatch(unreferenced.message);
    const unknown = build({
      mentions: { has: () => false },
      content: 'hi',
      reference: { messageId: 'never-seen' },
    });
    await dispatch(unknown.message);
    expect(unreferenced.reply).not.toHaveBeenCalled();
    expect(unknown.reply).not.toHaveBeenCalled();
    expect(chat).not.toHaveBeenCalled();
  });

  it('rethrows a usage lookup failure instead of answering', async () => {
    const failure = new DatabaseError({
      code: 'DATABASE_UNKNOWN',
      messageKey: 'errors:db.query_failed',
      context: { operation: 'usage' },
    });
    const { build, dispatch, chat, repos } = await setup();
    vi.mocked(repos.aiUsage.windowSince).mockResolvedValueOnce(err(failure));
    const request = build();
    await expect(dispatch(request.message)).rejects.toBe(failure);
    expect(request.reply).not.toHaveBeenCalled();
    expect(chat).not.toHaveBeenCalled();
  });

  it('tells a rate limited member when to retry and does not call the provider', async () => {
    const { build, dispatch, chat } = await setup({ windowCount: 10_000 });
    const request = build();
    await dispatch(request.message);
    expect(chat).not.toHaveBeenCalled();
    expect(request.reply).toHaveBeenCalledExactlyOnceWith({
      content: 'replies:llm_chat.rate_limited',
      allowedMentions: NO_MENTIONS,
    });
  });
});

describe('llm-chat delivery', () => {
  it('counts each delivered answer, new or continued, as a use by the member', async () => {
    const { build, dispatch, usage } = await setup();
    await dispatch(build().message);
    await dispatch(
      build({ mentions: { has: () => false }, content: 'more', reference: { messageId: 'ph-1' } })
        .message,
    );
    expect(usage.record.mock.calls).toEqual([
      ['guild-1', 'llm_chat:reply', 'member-1'],
      ['guild-1', 'llm_chat:reply', 'member-1'],
    ]);
  });

  it('appends the usage footer with the unknown-cost label for unpriced models', async () => {
    const { build, dispatch, chat } = await setup();
    chat.mockResolvedValue(
      ok({ content: 'Answer', usage: { inputTokens: 3, outputTokens: 4 } as never }),
    );
    const request = build();
    await dispatch(request.message);
    expect(request.placeholder.edit).toHaveBeenCalledExactlyOnceWith({
      content: 'Answer\n-# 3 in / 4 out · replies:llm_chat.cost_unknown',
      allowedMentions: NO_MENTIONS,
    });
  });

  it('splits long answers at paragraph, line and word boundaries without pings', async () => {
    const para = `${'a'.repeat(1500)}\n\n${'b'.repeat(1500)}`;
    const line = `${'c'.repeat(1500)}\n${'d'.repeat(1500)}`;
    const word = `${'e'.repeat(1500)} ${'f'.repeat(1500)}`;
    const solid = 'g'.repeat(4500);
    const expectations: [string, string[]][] = [
      [para, ['a'.repeat(1500), 'b'.repeat(1500)]],
      [line, ['c'.repeat(1500), 'd'.repeat(1500)]],
      [word, ['e'.repeat(1500), 'f'.repeat(1500)]],
      [solid, ['g'.repeat(2000), 'g'.repeat(2000), 'g'.repeat(500)]],
    ];
    for (const [text, chunks] of expectations) {
      const { build, dispatch, chat } = await setup();
      chat.mockResolvedValue(ok({ content: text, usage: null }));
      const request = build();
      await dispatch(request.message);
      expect(request.placeholder.edit).toHaveBeenCalledExactlyOnceWith({
        content: chunks[0],
        allowedMentions: NO_MENTIONS,
      });
      expect(request.send.mock.calls.map((call) => call[0])).toEqual(
        chunks.slice(1).map((content) => ({ content, allowedMentions: NO_MENTIONS })),
      );
    }
  });

  it('drops a whitespace-only remainder instead of sending an empty message', async () => {
    const { build, dispatch, chat } = await setup();
    chat.mockResolvedValue(ok({ content: `${'z'.repeat(2000)}   `, usage: null }));
    const request = build();
    await dispatch(request.message);
    expect(request.placeholder.edit).toHaveBeenCalledExactlyOnceWith({
      content: 'z'.repeat(2000),
      allowedMentions: NO_MENTIONS,
    });
    expect(request.send).not.toHaveBeenCalled();
  });

  it('falls back to a late split when no early boundary exists', async () => {
    const { build, dispatch, chat } = await setup();
    const text = `${'x'.repeat(100)}\n\n${'y'.repeat(2500)}`;
    chat.mockResolvedValue(ok({ content: text, usage: null }));
    const request = build();
    await dispatch(request.message);
    expect(request.placeholder.edit).toHaveBeenCalledWith({
      content: 'x'.repeat(100) + '\n\n' + 'y'.repeat(1898),
      allowedMentions: NO_MENTIONS,
    });
  });

  it('skips extra chunks when the channel cannot be sent to', async () => {
    const { build, dispatch, chat } = await setup();
    chat.mockResolvedValue(ok({ content: 'h'.repeat(4500), usage: null }));
    const request = build();
    (request.message as unknown as { channel: { isSendable: () => boolean } }).channel.isSendable =
      () => false;
    await dispatch(request.message);
    expect(request.placeholder.edit).toHaveBeenCalledOnce();
    expect(request.send).not.toHaveBeenCalled();
  });
});

describe('llm-chat reply withdrawal', () => {
  it('records the placeholder against the question before the answer arrives', async () => {
    const { build, dispatch, chat, recordReply } = await setup();
    const request = build();
    chat.mockImplementation(async () => {
      expect(recordReply).toHaveBeenCalledExactlyOnceWith(request.message, request.placeholder);
      return ok({ content: 'Reply', usage: null });
    });

    await dispatch(request.message);

    expect(chat).toHaveBeenCalledOnce();
    expect(recordReply).toHaveBeenCalledTimes(1);
  });

  it('records every extra message of a long answer', async () => {
    const { build, dispatch, chat, recordReply } = await setup();
    chat.mockResolvedValue(ok({ content: 'g'.repeat(4500), usage: null }));
    const request = build();

    await dispatch(request.message);

    expect(recordReply.mock.calls).toEqual([
      [request.message, request.placeholder],
      [request.message, { id: 'extra-1' }],
      [request.message, { id: 'extra-2' }],
    ]);
  });

  it('records the rate limit notice', async () => {
    const { build, dispatch, recordReply } = await setup({ windowCount: 10_000 });
    const request = build();

    await dispatch(request.message);

    expect(recordReply).toHaveBeenCalledExactlyOnceWith(request.message, request.placeholder);
  });

  it('answers without a recorder', async () => {
    const { build, dispatch } = await setup({ noRecorder: true });
    const request = build();

    await dispatch(request.message);

    expect(request.placeholder.edit).toHaveBeenCalledOnce();
  });
});

describe('llm-chat provider failures', () => {
  const failure = new LlmProviderError({
    code: 'LLM_RATE_LIMITED',
    messageKey: 'errors:llm.rate_limited',
    messageParams: { provider: 'xai' },
    context: { operation: 'test' },
  });

  it('shows the translated error in the placeholder and logs it for the guild', async () => {
    const { build, dispatch, chat, logger, usage } = await setup();
    chat.mockResolvedValue(err(failure));
    const request = build();
    await dispatch(request.message);
    expect(usage.record).not.toHaveBeenCalled();
    expect(request.placeholder.edit).toHaveBeenCalledExactlyOnceWith({
      content: 'errors:llm.rate_limited',
      allowedMentions: NO_MENTIONS,
    });
    expect(logger.error).toHaveBeenCalledWith({ err: failure }, 'errorLogger');
  });

  it('posts the error as a new message when the placeholder cannot be edited', async () => {
    const { build, dispatch, chat } = await setup();
    chat.mockResolvedValue(err(failure));
    const request = build();
    request.placeholder.edit.mockRejectedValueOnce(new Error('deleted'));
    await dispatch(request.message);
    expect(request.placeholder.channel.send).toHaveBeenCalledExactlyOnceWith({
      content: 'errors:llm.rate_limited',
      allowedMentions: NO_MENTIONS,
    });
  });

  it('stays quiet when the placeholder is gone and its channel is not sendable', async () => {
    const { build, dispatch, chat } = await setup();
    chat.mockResolvedValue(err(failure));
    const request = build();
    request.placeholder.edit.mockRejectedValueOnce(new Error('deleted'));
    request.placeholder.channel.isSendable = () => false;
    await dispatch(request.message);
    expect(request.placeholder.channel.send).not.toHaveBeenCalled();
  });

  it('reports a failed continuation without extending the session history', async () => {
    const { build, dispatch, chat } = await setup();
    const first = build();
    await dispatch(first.message);
    chat.mockResolvedValueOnce(err(failure));
    const second = build({
      mentions: { has: () => false },
      content: 'more',
      reference: { messageId: 'ph-1' },
    });
    await dispatch(second.message);
    expect(second.placeholder.edit).toHaveBeenCalledWith({
      content: 'errors:llm.rate_limited',
      allowedMentions: NO_MENTIONS,
    });
    const third = build({
      mentions: { has: () => false },
      content: 'again',
      reference: { messageId: 'ph-1' },
    });
    await dispatch(third.message);
    expect(chat.mock.calls.at(-1)![0]).toEqual([
      { role: 'user', content: 'hello' },
      { role: 'assistant', content: 'Reply' },
      { role: 'user', content: 'again' },
    ]);
  });

  it('does not open a session when the first answer fails', async () => {
    const { build, dispatch, chat } = await setup();
    chat.mockResolvedValueOnce(err(failure));
    await dispatch(build().message);
    const follow = build({
      mentions: { has: () => false },
      content: 'again',
      reference: { messageId: 'ph-1' },
    });
    await dispatch(follow.message);
    expect(follow.reply).not.toHaveBeenCalled();
    expect(chat).toHaveBeenCalledOnce();
  });
});
