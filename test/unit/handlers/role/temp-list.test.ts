/**
 * `/role temp list` answers with one private Components V2 message paged
 * in place, and its page buttons re-read the store for the presser who
 * opened the list.
 */
import { MessageFlags } from 'discord.js';
import { describe, expect, it, vi } from 'vitest';
import TempRoleList from '../../../../src/handlers/commands/role/actions/temp-list';
import temp_role_list from '../../../../src/handlers/buttons/temp_role_list';
import { err, ok } from '../../../../src/core/result';
import { databaseErrorFrom } from '../../../../src/persistence/error-translator';
import { buildFakeBot, echoTranslatorWithParams } from '../../../fixtures/discord/bot-fake';
import {
  buildButtonInteraction,
  buildChatInputInteraction,
  newInteractionSink,
} from '../../../fixtures/discord/interaction-builder';
import { buildMessage } from '../../../fixtures/discord/message-builder';
import { cardButtonIds, cardText } from '../../../fixtures/discord/v2-card';

const role = (roleId: string, expiresAt: number) => ({
  role_id: roleId,
  creator_id: `creator-${roleId}`,
  role_name: '@everyone',
  expires_at: expiresAt,
});

const build = () => {
  const listAll = vi.fn().mockResolvedValue(ok([]));
  const getRepos = vi.fn().mockReturnValue({ tempRole: { listAll } });
  const { bot, logger } = buildFakeBot({ getRepos, translator: echoTranslatorWithParams() });
  const sink = newInteractionSink();
  const interaction = buildChatInputInteraction({ guildId: 'g1', sink });
  return { bot, logger, sink, interaction, listAll, getRepos };
};

const body = (sent: unknown) => sent as { components: unknown[]; flags: number };

describe('/role temp list', () => {
  it('lists role and creator mentions in expiry order without echoing untrusted role names', async () => {
    const input = [role('later', 2_999), role('sooner', 1_001)];
    const { bot, sink, interaction, listAll } = build();
    listAll.mockResolvedValue(ok(input));

    await new TempRoleList().execute(interaction, bot);

    expect(sink.defers).toEqual([{ flags: MessageFlags.Ephemeral }]);
    const sent = body(sink.editReplies[0]);
    expect(sent.flags & MessageFlags.IsComponentsV2).toBeTruthy();
    expect(cardText(sent.components)).toBe(
      [
        '### replies:temp_role.list_header:{"count":2}',
        'replies:temp_role.list_line:{"role":"<@&sooner>","creator":"<@creator-sooner>","expiry":"<t:1:R>"}',
        'replies:temp_role.list_line:{"role":"<@&later>","creator":"<@creator-later>","expiry":"<t:2:R>"}',
      ].join('\n'),
    );
    expect(cardButtonIds(sent.components)).toEqual([]);
    expect(input.map((doc) => doc.role_id)).toEqual(['later', 'sooner']);
    expect(cardText(sent.components)).not.toContain('@everyone');
  });

  it('answers an empty registry privately', async () => {
    const { bot, sink, interaction } = build();
    await new TempRoleList().execute(interaction, bot);
    expect(cardText(body(sink.editReplies[0]).components)).toBe('replies:temp_role.list_empty');
    expect(sink.followUps).toEqual([]);
  });

  it('pages a long listing in one message instead of follow-ups', async () => {
    const { bot, sink, interaction, listAll } = build();
    listAll.mockResolvedValue(
      ok(Array.from({ length: 50 }, (_, index) => role(`${index}`, 1_000))),
    );

    await new TempRoleList().execute(interaction, bot);

    expect(sink.followUps).toEqual([]);
    const sent = body(sink.editReplies[0]);
    expect(cardText(sent.components).match(/list_line/gu)).toHaveLength(20);
    expect(cardButtonIds(sent.components)).toEqual([
      'temp_role_list|0',
      'temp_role_list|-1',
      'temp_role_list|1',
    ]);
  });

  it('reports unavailable repositories without attempting a list', async () => {
    const { bot, sink, interaction, getRepos, listAll } = build();
    getRepos.mockReturnValue(undefined);
    await new TempRoleList().execute(interaction, bot);
    expect(sink.editReplies).toEqual([{ content: 'errors:db.not_found' }]);
    expect(listAll).not.toHaveBeenCalled();
  });

  it('rejects use outside a guild before resolving repositories', async () => {
    const { bot, getRepos, listAll } = build();
    const sink = newInteractionSink();
    const interaction = buildChatInputInteraction({ guildId: null, sink });
    await new TempRoleList().execute(interaction, bot);
    expect(sink.editReplies).toEqual([{ content: 'errors:command.guild_only' }]);
    expect(getRepos).not.toHaveBeenCalled();
    expect(listAll).not.toHaveBeenCalled();
  });

  it('logs a failed list and edits the deferred reply with the error fallback', async () => {
    const { bot, logger, sink, interaction, listAll } = build();
    listAll.mockResolvedValue(
      err(databaseErrorFrom(new Error('database unavailable'), { operation: 'temp_role.test' })),
    );
    await new TempRoleList().execute(interaction, bot);
    expect(sink.editReplies[0]?.content).toMatch(/^replies:temp_role.failed:/);
    expect(logger.error).toHaveBeenCalled();
    expect(sink.replies).toEqual([]);
  });
});

describe('temp_role_list buttons', () => {
  const press = async (customId: string, opener = 'u-1', presser = 'u-1') => {
    const { bot, listAll } = build();
    listAll.mockResolvedValue(ok(Array.from({ length: 25 }, (_, i) => role(`r${String(i)}`, i))));
    const sink = newInteractionSink();
    await new temp_role_list().execute(
      buildButtonInteraction({
        customId,
        userId: presser,
        guildId: 'g1',
        sink,
        message: buildMessage({ interactionMetadata: { user: { id: opener } } }),
      }),
      bot,
    );
    return sink;
  };

  it('re-renders the requested page in place', async () => {
    const sink = await press('temp_role_list|1');

    expect(sink.deferUpdates).toHaveLength(1);
    const text = cardText(body(sink.editReplies[0]).components);
    expect(text.match(/list_line/gu)).toHaveLength(5);
    expect(text).toContain('<@&r24>');
  });

  it.each([
    ['a malformed id', 'temp_role_list|x', 'u-1', 'list_stale'],
    ['someone else’s list', 'temp_role_list|0', 'u-2', 'list_not_yours'],
  ])('refuses %s privately', async (_label, customId, presser, key) => {
    const sink = await press(customId, 'u-1', presser);

    expect(sink.replies).toEqual([
      { content: `replies:temp_role.${key}`, flags: MessageFlags.Ephemeral },
    ]);
    expect(sink.editReplies).toEqual([]);
  });
});
