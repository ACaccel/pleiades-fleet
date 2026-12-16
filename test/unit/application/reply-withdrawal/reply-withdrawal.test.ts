/**
 * Unit tests for {@link ReplyWithdrawal}: a deleted message takes its linked
 * replies with it, from memory and from the store; a reply recorded just
 * after its message was deleted is removed at once; records expire; and store
 * or Discord failures are reported without stopping the rest.
 */
import { describe, expect, it, vi } from 'vitest';

import {
  REPLY_LINK_TTL_MS,
  ReplyWithdrawal,
} from '../../../../src/application/reply-withdrawal/reply-withdrawal';
import { DatabaseError } from '../../../../src/core/errors';
import { err, ok } from '../../../../src/core/result';
import { createFakeClock } from '../../../../src/core/time';
import type { ReplyLink, ReplyLinkRepo } from '../../../../src/persistence/repositories';
import { spyLogger } from '../../../fixtures/runtime';

const NOW = 1_000_000;
const HOUR_MS = 60 * 60 * 1000;

const original = (id = 'm1') => ({ id, guildId: 'g1', channelId: 'c1' });
const unknownMessage = (): Error => Object.assign(new Error('Unknown Message'), { code: 10008 });
const dbError = (): DatabaseError =>
  new DatabaseError({
    code: 'DATABASE_UNKNOWN',
    messageKey: 'errors:db.query_failed',
    context: { operation: 'find' },
  });

const setup = (options: { repo?: boolean } = {}) => {
  const clock = createFakeClock(NOW);
  const logger = spyLogger();
  const record = vi.fn<ReplyLinkRepo['record']>(async () => ok(undefined));
  const take = vi.fn<ReplyLinkRepo['take']>(async () => ok([] as readonly ReplyLink[]));
  const deleteMessage = vi.fn(async (_channelId: string, _messageId: string) => undefined);
  const withdrawal = new ReplyWithdrawal({
    botId: 'bot',
    clock,
    logger,
    getRepo: () => (options.repo === false ? undefined : { record, take }),
    deleteMessage,
  });
  const flush = async (): Promise<void> => {
    await new Promise((resolve) => setImmediate(resolve));
  };
  return { clock, logger, record, take, deleteMessage, withdrawal, flush };
};

describe('ReplyWithdrawal', () => {
  it('deletes every recorded reply when the answered message is deleted', async () => {
    const { withdrawal, deleteMessage } = setup();
    withdrawal.recordReply(original(), { id: 'r1' });
    withdrawal.recordReply(original(), { id: 'r2' });

    await withdrawal.withdraw('g1', 'c1', ['m1']);

    expect(deleteMessage.mock.calls).toEqual([
      ['c1', 'r1'],
      ['c1', 'r2'],
    ]);
  });

  it('stores each link with the bot, channel and expiry', async () => {
    const { withdrawal, record, flush } = setup();

    withdrawal.recordReply(original(), { id: 'r1' });
    await flush();

    expect(record).toHaveBeenCalledExactlyOnceWith(
      'bot',
      'c1',
      'm1',
      'r1',
      new Date(NOW + REPLY_LINK_TTL_MS),
    );
  });

  it('withdraws replies known only to the store, as after a restart', async () => {
    const { withdrawal, take, deleteMessage } = setup();
    take.mockResolvedValue(ok([{ messageId: 'm1', channelId: 'c1', replyIds: ['r1', 'r2'] }]));

    await withdrawal.withdraw('g1', 'c1', ['m1']);

    expect(take).toHaveBeenCalledExactlyOnceWith('bot', ['m1'], new Date(NOW));
    expect(deleteMessage.mock.calls).toEqual([
      ['c1', 'r1'],
      ['c1', 'r2'],
    ]);
  });

  it('deletes a reply once when memory and the store both know it', async () => {
    const { withdrawal, take, deleteMessage } = setup();
    take.mockResolvedValue(ok([{ messageId: 'm1', channelId: 'c1', replyIds: ['r1'] }]));
    withdrawal.recordReply(original(), { id: 'r1' });

    await withdrawal.withdraw('g1', 'c1', ['m1']);

    expect(deleteMessage).toHaveBeenCalledExactlyOnceWith('c1', 'r1');
  });

  it('withdraws each message only once', async () => {
    const { withdrawal, deleteMessage } = setup();
    withdrawal.recordReply(original(), { id: 'r1' });

    await withdrawal.withdraw('g1', 'c1', ['m1']);
    await withdrawal.withdraw('g1', 'c1', ['m1']);

    expect(deleteMessage).toHaveBeenCalledTimes(1);
  });

  it('leaves the replies of other messages alone', async () => {
    const { withdrawal, deleteMessage } = setup();
    withdrawal.recordReply(original('m1'), { id: 'r1' });

    await withdrawal.withdraw('g1', 'c1', ['m2']);

    expect(deleteMessage).not.toHaveBeenCalled();
  });

  it('skips replies deleted in the same purge', async () => {
    const { withdrawal, deleteMessage } = setup();
    withdrawal.recordReply(original('m1'), { id: 'r1' });
    withdrawal.recordReply(original('m2'), { id: 'r2' });

    await withdrawal.withdraw('g1', 'c1', ['m1', 'm2', 'r2']);

    expect(deleteMessage).toHaveBeenCalledExactlyOnceWith('c1', 'r1');
  });

  it('deletes at once a reply recorded after its message was deleted', async () => {
    const { withdrawal, deleteMessage, record, flush } = setup();
    await withdrawal.withdraw('g1', 'c1', ['m1']);

    withdrawal.recordReply(original(), { id: 'r1' });
    await flush();

    expect(deleteMessage).toHaveBeenCalledExactlyOnceWith('c1', 'r1');
    expect(record).not.toHaveBeenCalled();
  });

  it('records a reply normally once the deletion is long past', async () => {
    const { withdrawal, clock, deleteMessage } = setup();
    await withdrawal.withdraw('g1', 'c1', ['m1']);
    clock.advance(HOUR_MS);

    withdrawal.recordReply(original(), { id: 'r1' });
    expect(deleteMessage).not.toHaveBeenCalled();
    await withdrawal.withdraw('g1', 'c1', ['m1']);

    expect(deleteMessage).toHaveBeenCalledExactlyOnceWith('c1', 'r1');
  });

  it('forgets an in-memory record once the link has expired', async () => {
    const { withdrawal, clock, deleteMessage } = setup();
    withdrawal.recordReply(original(), { id: 'r1' });
    clock.advance(REPLY_LINK_TTL_MS);

    await withdrawal.withdraw('g1', 'c1', ['m1']);

    expect(deleteMessage).not.toHaveBeenCalled();
  });

  it('works from memory alone when the guild has no store', async () => {
    const { withdrawal, deleteMessage, logger, flush } = setup({ repo: false });
    withdrawal.recordReply(original(), { id: 'r1' });
    await flush();

    await withdrawal.withdraw('g1', 'c1', ['m1']);

    expect(deleteMessage).toHaveBeenCalledExactlyOnceWith('c1', 'r1');
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('keeps a direct-message link in memory only', async () => {
    const { withdrawal, record, flush } = setup();

    withdrawal.recordReply({ id: 'm1', guildId: null, channelId: 'dm' }, { id: 'r1' });
    await flush();

    expect(record).not.toHaveBeenCalled();
  });

  it('reports a failed store write and still withdraws from memory', async () => {
    const { withdrawal, record, deleteMessage, logger, flush } = setup();
    record.mockResolvedValue(err(dbError()));
    withdrawal.recordReply(original(), { id: 'r1' });
    await flush();

    await withdrawal.withdraw('g1', 'c1', ['m1']);

    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(deleteMessage).toHaveBeenCalledExactlyOnceWith('c1', 'r1');
  });

  it.each([
    [
      'an error result',
      (take: ReturnType<typeof setup>['take']) => take.mockResolvedValue(err(dbError())),
    ],
    [
      'a rejection',
      (take: ReturnType<typeof setup>['take']) => take.mockRejectedValue(new Error('boom')),
    ],
  ])('reports a failed store read (%s) and still withdraws from memory', async (_name, fail) => {
    const { withdrawal, take, deleteMessage, logger } = setup();
    fail(take);
    withdrawal.recordReply(original(), { id: 'r1' });

    await withdrawal.withdraw('g1', 'c1', ['m1']);

    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(deleteMessage).toHaveBeenCalledExactlyOnceWith('c1', 'r1');
  });

  it('reports a store that throws while recording', async () => {
    const { withdrawal, record, logger, flush } = setup();
    record.mockRejectedValue(new Error('boom'));

    withdrawal.recordReply(original(), { id: 'r1' });
    await flush();

    expect(logger.error).toHaveBeenCalledTimes(1);
  });

  it('treats a reply someone already deleted as withdrawn', async () => {
    const { withdrawal, deleteMessage, logger } = setup();
    deleteMessage.mockRejectedValueOnce(unknownMessage());
    withdrawal.recordReply(original(), { id: 'r1' });
    withdrawal.recordReply(original(), { id: 'r2' });

    await withdrawal.withdraw('g1', 'c1', ['m1']);

    expect(deleteMessage).toHaveBeenCalledTimes(2);
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('logs any other deletion failure and continues with the next reply', async () => {
    const { withdrawal, deleteMessage, logger } = setup();
    deleteMessage.mockRejectedValueOnce(new Error('boom'));
    withdrawal.recordReply(original(), { id: 'r1' });
    withdrawal.recordReply(original(), { id: 'r2' });

    await withdrawal.withdraw('g1', 'c1', ['m1']);

    expect(deleteMessage).toHaveBeenCalledTimes(2);
    expect(logger.error).toHaveBeenCalledTimes(1);
  });
});
