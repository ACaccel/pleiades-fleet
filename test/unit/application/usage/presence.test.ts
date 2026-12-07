import { describe, expect, it, vi } from 'vitest';

import { BotPresencePublisher, type PresenceSnapshot } from '../../../../src/application/usage';
import { DatabaseError } from '../../../../src/core/errors/external-service-error';
import { err, ok } from '../../../../src/core/result';
import { createFakeClock } from '../../../../src/core/time/clock';
import type { BotPresenceRepo } from '../../../../src/persistence/repositories';
import { spyLogger } from '../../../fixtures/runtime';

const dbError = (): DatabaseError =>
  new DatabaseError({
    code: 'DATABASE_NETWORK',
    messageKey: 'errors:db.network',
    context: { operation: 'test' },
  });

const READY: PresenceSnapshot = { name: 'Nijika', guilds: [] };

const setup = (snapshot: PresenceSnapshot | null = READY, botKey: string | null = 'nijika') => {
  const save = vi.fn<BotPresenceRepo['save']>(async () => ok(undefined));
  const store = vi.fn(async () => ({ save, list: vi.fn() }) as unknown as BotPresenceRepo);
  const logger = spyLogger();
  const publisher = new BotPresencePublisher({
    botId: 'bot-1',
    botKey: botKey ?? undefined,
    usageEnabled: true,
    logDirAvailable: false,
    store,
    snapshot: () => snapshot ?? undefined,
    clock: createFakeClock(1_000),
    logger,
  });
  return { publisher, save, store, logger };
};

describe('BotPresencePublisher', () => {
  it('writes the bot entry with its guilds in id order', async () => {
    const { publisher, save } = setup({
      name: 'Nijika',
      guilds: [
        { id: '2', name: 'Two' },
        { id: '1', name: 'One' },
      ],
    });
    await publisher.publish();
    expect(save).toHaveBeenCalledWith({
      bot: 'bot-1',
      key: 'nijika',
      name: 'Nijika',
      guilds: [
        { id: '1', name: 'One' },
        { id: '2', name: 'Two' },
      ],
      logDirAvailable: false,
      usageEnabled: true,
      updatedAt: new Date(1_000),
    });
  });

  it('omits the key when the composition root has none', async () => {
    const { publisher, save } = setup(READY, null);
    await publisher.publish();
    expect(save.mock.calls[0]?.[0]).not.toHaveProperty('key');
  });

  it('writes nothing before the client is ready', async () => {
    const { publisher, store } = setup(null);
    await publisher.publish();
    expect(store).not.toHaveBeenCalled();
  });

  it('warns once per failing streak and logs the recovery', async () => {
    const { publisher, save, store, logger } = setup();
    save.mockResolvedValueOnce(err(dbError()));
    store.mockRejectedValueOnce(new Error('no connection'));
    await publisher.publish();
    await publisher.publish();
    expect(logger.warn).toHaveBeenCalledTimes(1);
    await publisher.publish();
    expect(logger.info).toHaveBeenCalledWith('usage: bot presence write recovered');
  });

  it('rewrites the entry on its interval until stopped', async () => {
    vi.useFakeTimers();
    try {
      const { publisher, save } = setup();
      publisher.start(1_000);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(save).toHaveBeenCalledTimes(2);
      publisher.stop();
      await vi.advanceTimersByTimeAsync(5_000);
      expect(save).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
