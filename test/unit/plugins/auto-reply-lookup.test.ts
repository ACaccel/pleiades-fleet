/**
 * What the auto-reply plugin does when a reply cannot be looked up: it
 * keeps answering with the static behaviours instead of failing the message.
 */
import { describe, expect, it, vi } from 'vitest';

import { TOKENS } from '../../../src/bot/tokens';
import { DatabaseError } from '../../../src/core/errors';
import { err, ok } from '../../../src/core/result';
import { createAutoReplyPlugin } from '../../../src/plugins/auto-reply';
import { buildMessage } from '../../fixtures/discord/message-builder';
import { buildGuildRegistry } from '../../fixtures/guild-registry';
import { buildPluginContext, spyLogger } from '../../fixtures/runtime';

const failure = new DatabaseError({
  code: 'DATABASE_UNKNOWN',
  messageKey: 'errors:db.query_failed',
  context: { operation: 'reply' },
});

interface ReplyRepoInput {
  readonly findByInput?: () => unknown;
  readonly sampleRandom?: () => unknown;
}

const setup = async (repo: ReplyRepoInput | undefined, rawConfig: unknown) => {
  const logger = spyLogger();
  const registry = buildGuildRegistry({
    repos: () =>
      repo === undefined
        ? undefined
        : {
            reply: {
              findByInput: async () => (repo.findByInput ?? (() => ok([])))(),
              sampleRandom: async () => (repo.sampleRandom ?? (() => ok(undefined)))(),
            },
          },
  });
  const ctx = buildPluginContext({ services: [[TOKENS.GuildRegistry, registry]], logger });
  const plugin = createAutoReplyPlugin(rawConfig);
  await plugin.init?.(ctx);
  const send = vi.fn(async () => undefined);
  const deliver = async (content: string, fields: Record<string, unknown> = {}) => {
    const message = buildMessage({
      content,
      guildId: 'g1',
      author: { id: 'u1', bot: false },
      channel: { isSendable: () => true, send },
      ...fields,
    });
    await plugin.events!.messageCreate!(ctx, message as never);
  };
  return { deliver, send, logger };
};

describe('auto-reply message gating', () => {
  it('ignores bots, channels it cannot send to and direct messages', async () => {
    const { deliver, send } = await setup(
      { sampleRandom: () => ok({ reply: 'lucky' }) },
      { globalLuckyProbability: 1 },
    );
    await deliver('hello', { author: { id: 'b', bot: true } });
    await deliver('hello', { channel: { isSendable: () => false, send } });
    await deliver('hello', { guildId: null });
    expect(send).not.toHaveBeenCalled();
  });
});

describe('auto-reply lookups that fail', () => {
  it('answers nothing from replies when the server has no database', async () => {
    const { deliver, send } = await setup(undefined, { globalLuckyProbability: 1 });
    await deliver('hello');
    expect(send).not.toHaveBeenCalled();
  });

  it('logs a failed keyword lookup and still rolls dice', async () => {
    const { deliver, send, logger } = await setup(
      { findByInput: () => err(failure) },
      { globalLuckyProbability: 0 },
    );
    await deliver('1d1');
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ guildId: 'g1', context: 'keyword' }),
      'auto-reply: reply lookup threw; continuing with static behaviours',
    );
    expect(send).toHaveBeenCalledWith(expect.stringContaining('1d1'));
  });

  it('logs a failed random lookup instead of rejecting the message', async () => {
    const { deliver, send, logger } = await setup(
      { sampleRandom: () => err(failure) },
      { globalLuckyProbability: 1 },
    );
    await expect(deliver('nothing special')).resolves.toBeUndefined();
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ guildId: 'g1', context: 'random' }),
      expect.any(String),
    );
    expect(send).not.toHaveBeenCalled();
  });

  it('says nothing when no stored keyword entry matches', async () => {
    const { deliver, send } = await setup(
      { findByInput: () => ok([]) },
      { globalLuckyProbability: 0 },
    );
    await deliver('hello');
    expect(send).not.toHaveBeenCalled();
  });
});

describe('auto-reply extras', () => {
  it('posts a random pool reply when the lucky roll hits', async () => {
    const { deliver, send } = await setup(
      { sampleRandom: () => ok({ reply: 'lucky' }) },
      { globalLuckyProbability: 1 },
    );
    await deliver('hello');
    expect(send).toHaveBeenCalledExactlyOnceWith({
      content: 'lucky',
      allowedMentions: { parse: [] },
    });
  });

  it('posts the long hair line for a matching message', async () => {
    const { deliver, send } = await setup({}, { globalLuckyProbability: 0 });
    await deliver('長髮男');
    expect(send).toHaveBeenCalledExactlyOnceWith('replies:auto_reply.long_hair_line');
  });
});
