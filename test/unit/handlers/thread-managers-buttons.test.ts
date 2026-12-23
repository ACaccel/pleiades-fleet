/**
 * Page buttons of the private `/thread manager list` panel: they page the
 * same message in place, recheck the admin list and the panel's opener on
 * every press, and never edit the V2 panel with an error.
 */
import { describe, expect, it, vi } from 'vitest';
import { ComponentType, MessageFlags } from 'discord.js';
import ThreadManagers from '../../../src/handlers/buttons/thread_managers';
import { err, ok } from '../../../src/core/result';
import { databaseErrorFrom } from '../../../src/persistence/error-translator';
import { buildFakeBot, echoTranslatorWithParams } from '../../fixtures/discord/bot-fake';
import { buildGuild } from '../../fixtures/discord/guild-builder';
import {
  buildButtonInteraction,
  newInteractionSink,
} from '../../fixtures/discord/interaction-builder';
import { expectV2Payload, ofType, texts, topLevel } from '../../fixtures/discord/v2-card';

const ADMIN = '100000000000000001';
const BOT = '100000000000000003';
const THREAD = '100000000000000002';
const assignments = Array.from({ length: 45 }, (_, i) => ({
  threadId: String(100000000000000100n + BigInt(i)),
  userId: String(100000000000000500n + BigInt(i)),
}));

const press = async (
  customId: string,
  opts: { actor?: string; opener?: string; fail?: boolean; threadMissing?: boolean } = {},
) => {
  const listGuildManagers = vi.fn(async () =>
    opts.fail === true
      ? err(databaseErrorFrom(new Error('down'), { operation: 'test' }))
      : ok([...assignments].reverse()),
  );
  const { bot, logger } = buildFakeBot({
    clientId: BOT,
    threadModerationEnabled: true,
    isAdmin: (id: string) => id === ADMIN,
    getRepos: () => ({ threadModeration: { listGuildManagers, listManagers: vi.fn() } }),
    translator: echoTranslatorWithParams(),
  });
  const guild = buildGuild({ id: 'guild' });
  Object.assign(guild.channels, {
    fetch: vi.fn(async () => (opts.threadMissing === true ? null : undefined)),
  });
  const sink = newInteractionSink();
  const v2 = { has: (flag: MessageFlags) => flag === MessageFlags.IsComponentsV2 };
  const interaction = buildButtonInteraction({
    customId,
    userId: opts.actor ?? ADMIN,
    guild,
    message: {
      flags: v2,
      interactionMetadata: { user: { id: opts.opener ?? ADMIN } },
    } as never,
    sink,
  });
  await new ThreadManagers().execute(interaction, bot);
  return { sink, logger, listGuildManagers };
};

describe('thread_managers buttons', () => {
  it('re-reads the assignments and pages the same message in place', async () => {
    const { sink, listGuildManagers } = await press('thread_managers|all|2');
    expect(listGuildManagers).toHaveBeenCalledWith(BOT);
    expect(sink.deferUpdates).toHaveLength(1);
    const edit = sink.editReplies[0]!;
    expect(edit).toMatchObject({ content: '', flags: MessageFlags.IsComponentsV2 });
    const [header, rows] = texts(
      expectV2Payload({ ...edit, content: undefined, embeds: undefined }),
    );
    expect(header).toBe(
      'replies:thread_moderation.manager_guild_list:{"count":45,"page":2,"pages":3}',
    );
    expect(rows?.split('\n')).toHaveLength(20);
    expect(rows?.split('\n')[0]).toContain(`<#${assignments[20]!.threadId}>`);
    expect(
      ofType(topLevel(edit), ComponentType.Button).map(
        (button) => (button as { custom_id?: string }).custom_id,
      ),
    ).toEqual(['thread_managers|all|1', 'thread_managers|all|0', 'thread_managers|all|3']);
  });

  it('clamps a page beyond the shrunken list', async () => {
    const { sink } = await press('thread_managers|all|9');
    expect(texts(topLevel(sink.editReplies[0]!))[0]).toContain('"page":3');
  });

  it.each([
    ['a malformed ID', 'thread_managers|all|0', {}, 'list_stale'],
    ['a press by someone else', 'thread_managers|all|2', { opener: '9' }, 'list_forbidden'],
    [
      'a press by a removed admin',
      'thread_managers|all|2',
      { actor: '9', opener: '9' },
      'manager_admin_only',
    ],
  ] as const)('refuses %s privately without touching the panel', async (_label, id, opts, key) => {
    const { sink, listGuildManagers } = await press(id, opts);
    expect(sink.replies).toEqual([
      {
        content: `replies:thread_moderation.${key}`,
        allowedMentions: { parse: [] },
        flags: MessageFlags.Ephemeral,
      },
    ]);
    expect(sink.deferUpdates).toEqual([]);
    expect(listGuildManagers).not.toHaveBeenCalled();
  });

  it('follows up privately when the filtered thread is gone', async () => {
    const { sink } = await press(`thread_managers|${THREAD}|1`, { threadMissing: true });
    expect(sink.editReplies).toEqual([]);
    expect(sink.followUps).toEqual([
      {
        content: 'replies:thread_moderation.thread_only',
        allowedMentions: { parse: [] },
        flags: MessageFlags.Ephemeral,
      },
    ]);
  });

  it('follows up privately with a trace ID when the lookup fails', async () => {
    const { sink } = await press('thread_managers|all|1', { fail: true });
    expect(sink.editReplies).toEqual([]);
    expect(sink.followUps[0]).toMatchObject({ flags: MessageFlags.Ephemeral });
  });
});
