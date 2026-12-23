/**
 * `/ai whitelist list` as a paged V2 panel, its buttons (paging and Remove
 * with an in-place confirmation, rechecking the admin list on every press)
 * and the Show full prompt button beside a shortened system prompt.
 */
import { ComponentType, MessageFlags } from 'discord.js';
import { describe, expect, it, vi } from 'vitest';

import AiWhitelistList from '../../../../src/handlers/commands/ai/actions/whitelist-list';
import AiWhitelistButton from '../../../../src/handlers/buttons/ai_whitelist';
import AiPromptButton from '../../../../src/handlers/buttons/ai_prompt';
import {
  aiWhitelistPanel,
  decodeAiWhitelistCustomId,
  encodeAiWhitelistCustomId,
} from '../../../../src/handlers/commands/ai/shared/whitelist-view';
import {
  aiFullPromptMessage,
  decodeAiPromptCustomId,
  encodeAiPromptCustomId,
} from '../../../../src/handlers/commands/ai/shared/settings-view';
import { bindTranslator } from '../../../../src/core/i18n';
import { err, ok } from '../../../../src/core/result';
import { databaseErrorFrom } from '../../../../src/persistence/error-translator';
import { buildFakeBot, echoTranslatorWithParams } from '../../../fixtures/discord/bot-fake';
import {
  buildButtonInteraction,
  buildChatInputInteraction,
  newInteractionSink,
} from '../../../fixtures/discord/interaction-builder';
import { expectV2Payload, ofType, texts, topLevel } from '../../../fixtures/discord/v2-card';

const t = bindTranslator(echoTranslatorWithParams());
const ADMIN = '900000000000000001';
const entry = (index: number) => ({
  userId: String(100_000_000_000_000_000n + BigInt(index)),
  provider: 'xai',
  model: 'grok-4',
});
const entries = (count: number) => Array.from({ length: count }, (_, index) => entry(index));

type Payload = Parameters<typeof topLevel>[0];
const buttonIds = (payload: Payload) =>
  ofType(topLevel(payload), ComponentType.Button).map(
    (button) => (button as { custom_id?: string }).custom_id,
  );
const textOf = (payload: Payload) => texts(topLevel(payload)).join('\n');

const store = (rows: ReturnType<typeof entries>, fail?: 'list' | 'delete') => {
  const current = [...rows];
  const failure = () => err(databaseErrorFrom(new Error('boom'), { operation: 'test' }));
  return {
    current,
    userApiSetting: {
      listAll: vi.fn(async () => (fail === 'list' ? failure() : ok([...current]))),
      deleteByUserId: vi.fn(async (id: string) => {
        if (fail === 'delete') return failure();
        const index = current.findIndex((row) => row.userId === id);
        if (index < 0) return ok(false);
        current.splice(index, 1);
        return ok(true);
      }),
      findByUserId: vi.fn(async (id: string) =>
        ok(id === ADMIN ? { system_prompt: 'z'.repeat(1500) } : undefined),
      ),
    },
  };
};

const botWith = (repo: ReturnType<typeof store>) =>
  buildFakeBot({
    translator: echoTranslatorWithParams(),
    isAdmin: (id: string) => id === ADMIN,
    getRepos: (id: string) => (id === 'g-1' ? { userApiSetting: repo.userApiSetting } : undefined),
    connectionManager: undefined,
  });

const press = async (
  customId: string,
  repo: ReturnType<typeof store>,
  userId = ADMIN,
  Handler: typeof AiWhitelistButton | typeof AiPromptButton = AiWhitelistButton,
) => {
  const sink = newInteractionSink();
  const { bot, logger } = botWith(repo);
  // The pressed panel is a V2 message, which an error reply must not edit.
  const message = { flags: { has: (flag: MessageFlags) => flag === MessageFlags.IsComponentsV2 } };
  await new Handler().execute(
    buildButtonInteraction({ customId, userId, sink, message: message as never }),
    bot,
  );
  return { sink, logger };
};

describe('whitelist panel', () => {
  it('shows one section per member with Remove beside it, within the V2 limits', () => {
    const panel = aiWhitelistPanel(t, entries(25), 0);
    expect(panel).toMatchObject({
      content: '',
      embeds: [],
      flags: MessageFlags.IsComponentsV2,
      allowedMentions: { parse: [] },
    });
    expectV2Payload({ ...panel, content: undefined, embeds: undefined });
    const sections = ofType(topLevel(panel), ComponentType.Section);
    expect(sections).toHaveLength(10);
    expect(sections[0]?.accessory).toMatchObject({
      custom_id: `ai_whitelist|remove|${entry(0).userId}|0`,
      label: 'replies:ai_whitelist.remove',
    });
    expect(textOf(panel)).toContain(`<@${entry(0).userId}> — \`xai\` / \`grok-4\``);
    expect(textOf(panel)).toContain('replies:ai_whitelist.title:{"count":25}');
    expect(buttonIds(panel).slice(-3)).toEqual([
      'ai_whitelist|page|0',
      'ai_whitelist|page|-',
      'ai_whitelist|page|1',
    ]);
  });

  it('clamps a stale page and shows the empty state', () => {
    expect(textOf(aiWhitelistPanel(t, entries(3), 7))).toContain(entry(2).userId);
    const empty = aiWhitelistPanel(t, [], 0);
    expect(textOf(empty)).toContain('replies:ai_whitelist.empty');
    expect(buttonIds(empty)).toEqual([]);
  });

  it('asks for confirmation in place, staying within the component limit', () => {
    const panel = aiWhitelistPanel(t, entries(10), 0, { confirming: entry(9).userId });
    expectV2Payload({ ...panel, content: undefined, embeds: undefined });
    expect(buttonIds(panel)).toContain(`ai_whitelist|confirm|${entry(9).userId}|0`);
    expect(textOf(panel)).toContain('-# replies:ai_whitelist.confirm_hint');
  });

  it('round-trips its custom IDs and rejects others', () => {
    for (const action of [
      { kind: 'page', page: 3 },
      { kind: 'remove', userId: entry(1).userId, page: 2 },
      { kind: 'confirm', userId: entry(1).userId, page: 0 },
    ] as const)
      expect(decodeAiWhitelistCustomId(encodeAiWhitelistCustomId(action))).toEqual(action);
    for (const id of ['ai_whitelist|page|-', 'ai_whitelist|remove|x|1', 'ai_whitelist|drop|1|1'])
      expect(decodeAiWhitelistCustomId(id)).toBeUndefined();
    expect(decodeAiPromptCustomId(encodeAiPromptCustomId(ADMIN))).toBe(ADMIN);
    expect(decodeAiPromptCustomId('ai_prompt|not-an-id')).toBeUndefined();
  });
});

describe('/ai whitelist list', () => {
  it('replies with the first page as a private panel', async () => {
    const repo = store(entries(12));
    const sink = newInteractionSink();
    const { bot } = botWith(repo);
    await new AiWhitelistList().execute(
      buildChatInputInteraction({ commandName: 'ai', userId: ADMIN, sink }),
      bot,
    );
    expect(sink.defers).toEqual([{ flags: MessageFlags.Ephemeral }]);
    const [edit] = sink.editReplies;
    expect(edit?.flags).toBe(MessageFlags.IsComponentsV2);
    expect(ofType(topLevel(edit!), ComponentType.Section)).toHaveLength(10);
  });
});

describe('whitelist buttons', () => {
  it('pages in place', async () => {
    const repo = store(entries(12));
    const { sink } = await press('ai_whitelist|page|1', repo);
    expect(sink.deferUpdates).toHaveLength(1);
    expect(ofType(topLevel(sink.editReplies[0]!), ComponentType.Section)).toHaveLength(2);
  });

  it('asks before removing and removes on confirmation', async () => {
    const repo = store(entries(3));
    const target = entry(1).userId;
    const asked = await press(`ai_whitelist|remove|${target}|0`, repo);
    expect(repo.userApiSetting.deleteByUserId).not.toHaveBeenCalled();
    expect(buttonIds(asked.sink.editReplies[0]!)).toContain(`ai_whitelist|confirm|${target}|0`);

    const done = await press(`ai_whitelist|confirm|${target}|0`, repo);
    expect(repo.userApiSetting.deleteByUserId).toHaveBeenCalledWith(target);
    expect(repo.current.map((row) => row.userId)).not.toContain(target);
    const text = textOf(done.sink.editReplies[0]!);
    expect(text).toContain(`-# replies:ai_whitelist.removed:{"user":"<@${target}>"}`);
    expect(text).not.toContain(`<@${target}> —`);
  });

  it('reports a member removed meanwhile', async () => {
    const repo = store(entries(1));
    const { sink } = await press(`ai_whitelist|confirm|${entry(5).userId}|0`, repo);
    expect(textOf(sink.editReplies[0]!)).toContain('replies:ai_whitelist.not_in');
  });

  it('refuses a non-admin privately without changing anything', async () => {
    const repo = store(entries(2));
    const { sink } = await press(`ai_whitelist|confirm|${entry(0).userId}|0`, repo, '1');
    expect(sink.replies).toEqual([
      { content: 'errors:permission.admin_only_short', flags: MessageFlags.Ephemeral },
    ]);
    expect(sink.deferUpdates).toEqual([]);
    expect(repo.userApiSetting.deleteByUserId).not.toHaveBeenCalled();
  });

  it('answers a stale custom ID privately', async () => {
    const { sink } = await press('ai_whitelist|page|-', store([]));
    expect(sink.replies).toEqual([
      { content: 'replies:ai_whitelist.stale', flags: MessageFlags.Ephemeral },
    ]);
  });

  it('follows up privately when a removal fails, leaving the panel', async () => {
    const repo = store(entries(2), 'delete');
    const { sink } = await press(`ai_whitelist|confirm|${entry(0).userId}|0`, repo);
    expect(sink.editReplies).toEqual([]);
    expect(sink.followUps).toEqual([
      expect.objectContaining({
        content: expect.stringContaining('replies:ai_whitelist.failed'),
        flags: MessageFlags.Ephemeral,
      }),
    ]);
  });
});

describe('Show full prompt', () => {
  it('sends the whole prompt privately to its owner', async () => {
    const { sink } = await press(`ai_prompt|${ADMIN}`, store([]), ADMIN, AiPromptButton);
    const [reply] = sink.replies;
    expect(reply?.flags).toBe(MessageFlags.Ephemeral | MessageFlags.IsComponentsV2);
    expect(textOf(reply!)).toContain('z'.repeat(1500));
  });

  it("refuses someone else's prompt", async () => {
    const { sink } = await press(`ai_prompt|${ADMIN}`, store([]), '1', AiPromptButton);
    expect(sink.replies).toEqual([
      { content: 'replies:ai_status.prompt_not_yours', flags: MessageFlags.Ephemeral },
    ]);
  });

  it('attaches a prompt that does not fit the V2 text limit', () => {
    const message = aiFullPromptMessage(t, 'w'.repeat(4000));
    expect(message.files.map((file) => file.name)).toEqual(['system-prompt.txt']);
    expect(ofType(topLevel(message), ComponentType.File)).toEqual([
      expect.objectContaining({ file: { url: 'attachment://system-prompt.txt' } }),
    ]);
    expectV2Payload(message);
  });
});
