import { describe, expect, it, vi } from 'vitest';

import type { GuildInfo } from '../../../src/bot';
import { notifyDisabledPlugins } from '../../../src/bot/plugin-disabled-notice';
import type { Translator } from '../../../src/core/i18n';
import type { Logger } from '../../../src/core/logger';
import type { DisabledPlugin } from '../../../src/core/plugin';

const logger = (): Logger => {
  const log = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), child: () => log };
  return log as unknown as Logger;
};
const translator = {
  t: (key: string, params?: Record<string, unknown>) => `${key} ${JSON.stringify(params ?? {})}`,
} as unknown as Translator;
const guild = (id: string, send: ReturnType<typeof vi.fn> | undefined) =>
  ({
    bot_name: 'Nijika',
    guild: { id },
    channels: send === undefined ? {} : { debug: { isSendable: () => true, send } },
  }) as unknown as GuildInfo;
const disabled: DisabledPlugin[] = [
  { id: 'earthquake', phase: 'start', error: new Error('EADDRINUSE') },
  { id: 'giveaway', phase: 'onReady', error: new Error('boom') },
];

describe('notifyDisabledPlugins', () => {
  it('logs one error and posts one notice per guild with a debug channel', async () => {
    const log = logger();
    const send = vi.fn(async () => ({}));
    await notifyDisabledPlugins(
      disabled,
      [guild('1', send), guild('2', undefined)],
      translator,
      log,
    );
    expect(log.error).toHaveBeenCalledWith(
      {
        plugins: [
          { id: 'earthquake', phase: 'start' },
          { id: 'giveaway', phase: 'onReady' },
        ],
      },
      'plugins disabled at startup; the bot runs without them',
    );
    expect(send).toHaveBeenCalledTimes(1);
    const text = JSON.stringify(send.mock.calls[0]);
    expect(text).toContain('replies:base_bot.plugins_disabled');
    expect(text).toContain('\\"plugin\\":\\"earthquake\\",\\"phase\\":\\"start\\"');
    expect(text).toContain('\\"plugin\\":\\"giveaway\\",\\"phase\\":\\"onReady\\"');
  });

  it('does nothing when every plugin runs', async () => {
    const log = logger();
    const send = vi.fn();
    await notifyDisabledPlugins([], [guild('1', send)], translator, log);
    expect(log.error).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('logs a failed notice per guild and still reaches the other guilds', async () => {
    const log = logger();
    const failing = vi.fn(async () => {
      throw new Error('Missing Access');
    });
    const working = vi.fn(async () => ({}));
    await notifyDisabledPlugins(
      disabled,
      [guild('1', failing), guild('2', working)],
      translator,
      log,
    );
    expect(working).toHaveBeenCalledTimes(1);
    expect(log.error).toHaveBeenCalledTimes(2);
  });
});
