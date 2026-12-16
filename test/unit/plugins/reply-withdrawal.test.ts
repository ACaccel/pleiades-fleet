/**
 * Unit tests for {@link createReplyWithdrawalPlugin}: gateway deletion
 * packets are decoded, replies recorded through the returned recorder are
 * deleted over REST when their message is deleted, and failures stay inside
 * the plugin.
 */
import { Routes, type Client } from 'discord.js';
import { describe, expect, it, vi } from 'vitest';

import { TOKENS } from '../../../src/bot/tokens';
import { ok } from '../../../src/core/result';
import { createReplyWithdrawalPlugin } from '../../../src/plugins/reply-withdrawal';
import { decodeMessageDeletion } from '../../../src/plugins/reply-withdrawal/plugin';
import { buildGuildRegistry } from '../../fixtures/guild-registry';
import { buildPluginContext, spyLogger } from '../../fixtures/runtime';

const original = { id: 'm1', guildId: 'g1', channelId: 'c1' };
const deletion = (d: Record<string, unknown>, t = 'MESSAGE_DELETE') => ({ t, d });

describe('decodeMessageDeletion', () => {
  it('reads a single guild message deletion', () => {
    expect(decodeMessageDeletion(deletion({ id: 'm1', channel_id: 'c1', guild_id: 'g1' }))).toEqual(
      { guildId: 'g1', channelId: 'c1', messageIds: ['m1'] },
    );
  });

  it('reads a bulk deletion, dropping malformed ids', () => {
    const packet = deletion(
      { ids: ['m1', 7, 'm2'], channel_id: 'c1', guild_id: 'g1' },
      'MESSAGE_DELETE_BULK',
    );
    expect(decodeMessageDeletion(packet)).toEqual({
      guildId: 'g1',
      channelId: 'c1',
      messageIds: ['m1', 'm2'],
    });
  });

  it.each([
    ['another event', deletion({ id: 'm1', channel_id: 'c1', guild_id: 'g1' }, 'MESSAGE_CREATE')],
    ['a direct message', deletion({ id: 'm1', channel_id: 'c1' })],
    ['a deletion without an id', deletion({ channel_id: 'c1', guild_id: 'g1' })],
    [
      'an empty purge',
      deletion({ ids: [], channel_id: 'c1', guild_id: 'g1' }, 'MESSAGE_DELETE_BULK'),
    ],
    ['a packet without data', { t: 'MESSAGE_DELETE' }],
    ['a non-object', 'MESSAGE_DELETE'],
  ])('ignores %s', (_name, packet) => {
    expect(decodeMessageDeletion(packet)).toBeUndefined();
  });
});

describe('createReplyWithdrawalPlugin', () => {
  const setup = async (init = true) => {
    const logger = spyLogger();
    const restDelete = vi.fn(async (_route: string) => undefined);
    const record = vi.fn(async () => ok(undefined));
    const take = vi.fn(async () => ok([]));
    const context = buildPluginContext({
      logger,
      eventName: 'raw',
      services: [
        [TOKENS.DiscordClient, { rest: { delete: restDelete } } as unknown as Client],
        [
          TOKENS.GuildRegistry,
          buildGuildRegistry({ repos: () => ({ replyLink: { record, take } }) }),
        ],
      ],
    });
    const { plugin, recorder } = createReplyWithdrawalPlugin({ botId: 'bot' });
    if (init) await plugin.init?.(context);
    const raw = async (packet: unknown): Promise<void> => {
      await plugin.events?.raw?.(context, packet, 0);
    };
    return { logger, restDelete, record, take, recorder, raw };
  };

  it('deletes a recorded reply over REST when its message is deleted', async () => {
    const { recorder, raw, restDelete, record, take } = await setup();
    recorder.recordReply(original, { id: 'r1' });

    await raw(deletion({ id: 'm1', channel_id: 'c1', guild_id: 'g1' }));

    expect(restDelete).toHaveBeenCalledExactlyOnceWith(Routes.channelMessage('c1', 'r1'));
    expect(record).toHaveBeenCalledWith('bot', 'c1', 'm1', 'r1', expect.any(Date));
    expect(take).toHaveBeenCalledWith('bot', ['m1'], expect.any(Date));
  });

  it('withdraws the replies of a purge', async () => {
    const { recorder, raw, restDelete } = await setup();
    recorder.recordReply(original, { id: 'r1' });

    await raw(
      deletion({ ids: ['m0', 'm1'], channel_id: 'c1', guild_id: 'g1' }, 'MESSAGE_DELETE_BULK'),
    );

    expect(restDelete).toHaveBeenCalledExactlyOnceWith(Routes.channelMessage('c1', 'r1'));
  });

  it('ignores every other gateway packet', async () => {
    const { recorder, raw, restDelete, take } = await setup();
    recorder.recordReply(original, { id: 'r1' });

    await raw(deletion({ id: 'm1', channel_id: 'c1', guild_id: 'g1' }, 'MESSAGE_UPDATE'));

    expect(take).not.toHaveBeenCalled();
    expect(restDelete).not.toHaveBeenCalled();
  });

  it('records and withdraws nothing before init', async () => {
    const { recorder, raw, restDelete, record } = await setup(false);

    recorder.recordReply(original, { id: 'r1' });
    await raw(deletion({ id: 'm1', channel_id: 'c1', guild_id: 'g1' }));

    expect(record).not.toHaveBeenCalled();
    expect(restDelete).not.toHaveBeenCalled();
  });

  it('logs a failed deletion instead of rejecting the event', async () => {
    const { recorder, raw, restDelete, logger } = await setup();
    restDelete.mockRejectedValue(new Error('Missing Permissions'));
    recorder.recordReply(original, { id: 'r1' });

    await expect(raw(deletion({ id: 'm1', channel_id: 'c1', guild_id: 'g1' }))).resolves.toBe(
      undefined,
    );

    expect(logger.error).toHaveBeenCalledTimes(1);
  });
});
