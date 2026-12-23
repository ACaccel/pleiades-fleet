/**
 * A message-banned member's messages must never trigger stored or LLM
 * auto-replies, even when Discord refuses the deletion.
 */
import type { ClientEvents } from 'discord.js';
import { describe, expect, it, vi } from 'vitest';
import { MemberPunishments } from '../../../src/application/moderation-vote/member-punishments';
import { PunishmentGate } from '../../../src/bot/punishment-gate';
import { TOKENS } from '../../../src/bot/tokens';
import { areAutoRepliesSuppressed } from '../../../src/infra/discord/suppressed-auto-replies';
import { createAutoReplyPlugin } from '../../../src/plugins/auto-reply';
import { createLlmAutoReplyPlugin } from '../../../src/plugins/llm-auto-reply';
import { buildMessage } from '../../fixtures/discord/message-builder';
import { buildPluginContext, echoTranslator } from '../../fixtures/runtime';

const targetId = '100000000000000001';
const build = async () => {
  let now = Date.now();
  const punishments = new MemberPunishments(() => now);
  const lookup = vi.fn(async () => ({ ok: true, value: [{ reply: 'matched' }] }));
  const ctx = buildPluginContext({
    services: [[TOKENS.GuildRegistry, { getRepos: () => ({ reply: { findByInput: lookup } }) }]],
  });
  const auto = createAutoReplyPlugin({
    globalLuckyProbability: 1,
  });
  await auto.init?.(ctx);
  const llmReply = vi.fn();
  const llm = createLlmAutoReplyPlugin(
    { enabled: true, probability: 1, endpoint: 'https://llm.invalid/chat' },
    { clientId: 'bot', client: { reply: llmReply } },
  );
  const gate = new PunishmentGate({
    punishments,
    logger: ctx.logger,
    translator: echoTranslator(),
    isAdmin: () => false,
  });
  const start = (durationMs = 1000) =>
    punishments.add({
      guildId: 'g1',
      userId: targetId,
      mode: 'message_ban',
      until: now + durationMs,
    });
  const message = (content = '2d6', userId = targetId, guildId = 'g1') => {
    const del = vi.fn(async () => undefined);
    const send = vi.fn(async () => undefined);
    const fetchMessages = vi.fn(async () => new Map());
    const reply = vi.fn(async () => undefined);
    const msg = buildMessage({
      content,
      author: { id: userId, bot: false },
      guild: { id: guildId },
      guildId,
      channelId: 'c1',
      createdTimestamp: Date.now(),
      mentions: { has: () => true },
      channel: { isSendable: () => true, messages: { fetch: fetchMessages }, send },
      reply,
      delete: del,
    }) as ClientEvents['messageCreate'][0];
    return { msg, del, send, fetchMessages, reply };
  };
  // The gate marks the message synchronously; plugins then run even though the
  // bridge would withhold it, proving the marker alone silences them.
  const emit = async (sent: ReturnType<typeof message>) => {
    void gate.allowMessage(sent.msg, true);
    await auto.events?.messageCreate?.(ctx, sent.msg);
    await llm.events?.messageCreate?.(ctx, sent.msg);
  };
  const advance = (ms: number): void => {
    now += ms;
  };
  return { start, message, emit, advance, lookup, llmReply };
};

describe('/vote timeout message ban auto-reply suppression', () => {
  it.each(['2d6', '長髮男', '<@bot> hello'])(
    'blocks all reply paths before deletion finishes: %s',
    async (content) => {
      const f = await build();
      f.start();
      const sent = f.message(content);
      sent.del.mockImplementation(() => new Promise(() => undefined));
      await f.emit(sent);
      expect(sent.del).toHaveBeenCalledOnce();
      expect(f.lookup).not.toHaveBeenCalled();
      expect(sent.send).not.toHaveBeenCalled();
      expect(sent.reply).not.toHaveBeenCalled();
      expect(sent.fetchMessages).not.toHaveBeenCalled();
      expect(f.llmReply).not.toHaveBeenCalled();
    },
  );

  it('still blocks replies when deletion fails', async () => {
    const f = await build();
    f.start();
    const sent = f.message();
    sent.del.mockRejectedValue(new Error('Missing Permissions'));
    await f.emit(sent);
    expect(sent.send).not.toHaveBeenCalled();
    expect(f.lookup).not.toHaveBeenCalled();
  });

  it('leaves other users and guilds unaffected and resumes at expiry', async () => {
    const f = await build();
    f.start();
    for (const sent of [f.message('2d6', 'other'), f.message('2d6', targetId, 'other')]) {
      await f.emit(sent);
      expect(sent.del).not.toHaveBeenCalled();
      expect(sent.send).toHaveBeenCalled();
    }
    f.advance(1000);
    const sent = f.message();
    await f.emit(sent);
    expect(areAutoRepliesSuppressed(sent.msg)).toBe(false);
    expect(sent.del).not.toHaveBeenCalled();
    expect(sent.send).toHaveBeenCalled();
  });

  it('keeps overlapping punishments active until the last one expires', async () => {
    const f = await build();
    f.start(1000);
    f.start(2000);
    f.advance(1000);
    const sent = f.message();
    await f.emit(sent);
    expect(sent.send).not.toHaveBeenCalled();
    f.advance(1000);
    await f.emit(f.message());
    expect(f.lookup).toHaveBeenCalled();
  });
});
