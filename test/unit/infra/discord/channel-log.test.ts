import { describe, expect, it, vi } from 'vitest';

import { sendChannelLog } from '../../../../src/infra/discord';
import type { Logger } from '../../../../src/core/logger';

const fakeLogger = (): Logger =>
  ({
    error: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    debug: vi.fn(),
    trace: vi.fn(),
    fatal: vi.fn(),
    child: vi.fn(() => fakeLogger()),
  }) as unknown as Logger;

describe('sendChannelLog', () => {
  it('returns immediately when channel is undefined or not sendable', async () => {
    const logger = fakeLogger();
    await sendChannelLog(logger, undefined, 'hi');
    await sendChannelLog(logger, { isSendable: () => false } as never, 'hi');
    expect((logger.error as ReturnType<typeof vi.fn>).mock.calls.length).toBe(0);
  });

  it('sends the message once', async () => {
    const send = vi.fn(async () => undefined);
    const channel = { isSendable: () => true, send } as never;
    await sendChannelLog(undefined, channel, { components: [] });
    expect(send).toHaveBeenCalledExactlyOnceWith({ components: [] });
  });

  it('logs structured error on send failure', async () => {
    const logger = fakeLogger();
    const channel = {
      isSendable: () => true,
      send: vi.fn(async () => {
        throw new Error('Missing Permissions');
      }),
    } as never;
    await sendChannelLog(logger, channel, 'hi');
    expect((logger.error as ReturnType<typeof vi.fn>).mock.calls.length).toBe(1);
  });
});
