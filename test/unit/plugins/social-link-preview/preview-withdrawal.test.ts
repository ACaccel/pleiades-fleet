/**
 * Unit tests for {@link PreviewWithdrawal}: a deleted original takes its
 * recorded preview replies with it, a reply recorded just after its original
 * was deleted is removed at once, and records expire.
 */
import { describe, expect, it, vi } from 'vitest';
import { DiscordAPIError, RESTJSONErrorCodes, type Message } from 'discord.js';

import { PreviewWithdrawal } from '../../../../src/plugins/social-link-preview/internal/preview-withdrawal';
import { createFakeClock } from '../../../../src/core/time';
import { buildMessage } from '../../../fixtures/discord/message-builder';
import { spyLogger } from '../../../fixtures/runtime';

const HOUR_MS = 60 * 60 * 1000;

const unknownMessage = (): DiscordAPIError =>
  new DiscordAPIError(
    { message: 'Unknown Message', code: RESTJSONErrorCodes.UnknownMessage },
    RESTJSONErrorCodes.UnknownMessage,
    404,
    'DELETE',
    'https://discord.test/channels/c1/messages/r1',
    {},
  );

const makeOriginal = (id = 'm1') => {
  const deleteReply = vi.fn(async (_id: string) => undefined);
  const message = buildMessage({ id, channel: { messages: { delete: deleteReply } } });
  return { message, deleteReply };
};

const makeReply = (id: string) => {
  const remove = vi.fn(async () => undefined);
  return { reply: { id, delete: remove } as unknown as Message, remove };
};

const setup = () => {
  const clock = createFakeClock(1_000_000);
  const logger = spyLogger();
  return { clock, logger, withdrawal: new PreviewWithdrawal({ clock, logger }) };
};

describe('PreviewWithdrawal', () => {
  it('deletes every recorded reply when the original is deleted', async () => {
    const { withdrawal } = setup();
    const { message, deleteReply } = makeOriginal();
    withdrawal.recordReply(message, makeReply('r1').reply);
    withdrawal.recordReply(message, makeReply('r2').reply);

    await withdrawal.withdraw(message);

    expect(deleteReply.mock.calls).toEqual([['r1'], ['r2']]);
  });

  it('withdraws each original only once', async () => {
    const { withdrawal } = setup();
    const { message, deleteReply } = makeOriginal();
    withdrawal.recordReply(message, makeReply('r1').reply);

    await withdrawal.withdraw(message);
    await withdrawal.withdraw(message);

    expect(deleteReply).toHaveBeenCalledTimes(1);
  });

  it('leaves the previews of other messages alone', async () => {
    const { withdrawal } = setup();
    const kept = makeOriginal('m1');
    const deleted = makeOriginal('m2');
    withdrawal.recordReply(kept.message, makeReply('r1').reply);

    await withdrawal.withdraw(deleted.message);

    expect(deleted.deleteReply).not.toHaveBeenCalled();
    expect(kept.deleteReply).not.toHaveBeenCalled();
  });

  it('skips replies the caller reports as already deleted', async () => {
    const { withdrawal } = setup();
    const { message, deleteReply } = makeOriginal();
    withdrawal.recordReply(message, makeReply('r1').reply);
    withdrawal.recordReply(message, makeReply('r2').reply);

    await withdrawal.withdraw(message, (id) => id === 'r1');

    expect(deleteReply.mock.calls).toEqual([['r2']]);
  });

  it('deletes at once a reply recorded after its original was deleted', async () => {
    const { withdrawal } = setup();
    const { message } = makeOriginal();
    await withdrawal.withdraw(message);
    const { reply, remove } = makeReply('r1');

    withdrawal.recordReply(message, reply);
    await vi.waitFor(() => expect(remove).toHaveBeenCalledTimes(1));
  });

  it('records a reply normally once the deletion is long past', async () => {
    const { withdrawal, clock } = setup();
    const { message, deleteReply } = makeOriginal();
    await withdrawal.withdraw(message);
    clock.advance(HOUR_MS);
    const { reply, remove } = makeReply('r1');

    withdrawal.recordReply(message, reply);
    await withdrawal.withdraw(message);

    expect(remove).not.toHaveBeenCalled();
    expect(deleteReply).toHaveBeenCalledWith('r1');
  });

  it('forgets a record after a day', async () => {
    const { withdrawal, clock } = setup();
    const { message, deleteReply } = makeOriginal();
    withdrawal.recordReply(message, makeReply('r1').reply);
    clock.advance(24 * HOUR_MS);

    await withdrawal.withdraw(message);

    expect(deleteReply).not.toHaveBeenCalled();
  });

  it('treats a reply someone already deleted as withdrawn', async () => {
    const { withdrawal, logger } = setup();
    const { message, deleteReply } = makeOriginal();
    deleteReply.mockRejectedValueOnce(unknownMessage());
    withdrawal.recordReply(message, makeReply('r1').reply);
    withdrawal.recordReply(message, makeReply('r2').reply);

    await withdrawal.withdraw(message);

    expect(deleteReply).toHaveBeenCalledTimes(2);
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('logs any other deletion failure and continues with the next reply', async () => {
    const { withdrawal, logger } = setup();
    const { message, deleteReply } = makeOriginal();
    deleteReply.mockRejectedValueOnce(new Error('boom'));
    withdrawal.recordReply(message, makeReply('r1').reply);
    withdrawal.recordReply(message, makeReply('r2').reply);

    await withdrawal.withdraw(message);

    expect(deleteReply).toHaveBeenCalledTimes(2);
    expect(logger.error).toHaveBeenCalledTimes(1);
  });
});
