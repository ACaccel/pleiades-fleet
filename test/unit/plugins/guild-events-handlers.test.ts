import type { Message, PartialMessage } from 'discord.js';
import { describe, expect, it, vi } from 'vitest';
import type { GuildSettingsRuntime } from '../../../src/core/guild-settings';
import type { PermissionRankPolicy } from '../../../src/core/plugin';
import { handleMessageUpdate } from '../../../src/plugins/guild-events/handlers/message-update';
import {
  fetchPartialMessage,
  mirrorSuppressed,
} from '../../../src/plugins/guild-events/handlers/shared';

const message = (fields: Record<string, unknown> = {}): Message | PartialMessage =>
  ({
    channel: { id: 'c1', parentId: 'p1' },
    guild: { channels: { cache: { get: () => undefined } } },
    ...fields,
  }) as unknown as Message | PartialMessage;

describe('mirrorSuppressed', () => {
  const policy = (suppressed: boolean) => {
    const isSuppressed = vi.fn(() => suppressed);
    return { policy: { isSuppressed } as unknown as PermissionRankPolicy, isSuppressed };
  };
  const settings = (enabled: boolean) =>
    ({ isEnabled: vi.fn(() => enabled) }) as unknown as GuildSettingsRuntime;

  it('withholds the card when the guild switched the feature off for the channel', () => {
    const p = policy(false);
    expect(mirrorSuppressed({ settings: settings(false), policy: p.policy }, 'g', message())).toBe(
      true,
    );
    expect(p.isSuppressed).not.toHaveBeenCalled();
  });

  it('withholds the card above the rank ceiling, with or without guild settings', () => {
    expect(mirrorSuppressed({ policy: policy(true).policy }, 'g', message())).toBe(true);
    expect(
      mirrorSuppressed({ settings: settings(true), policy: policy(true).policy }, 'g', message()),
    ).toBe(true);
  });

  it('mirrors an enabled, unsuppressed channel and passes its ancestors', () => {
    const p = policy(false);
    expect(mirrorSuppressed({ settings: settings(true), policy: p.policy }, 'g', message())).toBe(
      false,
    );
    expect(p.isSuppressed).toHaveBeenCalledWith('g', 'guild_events', 'c1', ['p1']);
  });
});

describe('fetchPartialMessage', () => {
  it('leaves a complete message alone', async () => {
    const fetch = vi.fn();
    await fetchPartialMessage(message({ partial: false, fetch }), undefined, 'g');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('hydrates a partial message and logs a rejected fetch instead of throwing', async () => {
    const error = vi.fn();
    const logger = { child: () => ({ error }) } as never;
    const fetch = vi.fn(async () => {
      throw new Error('Unknown Message');
    });
    await expect(
      fetchPartialMessage(message({ partial: true, fetch }), logger, 'g'),
    ).resolves.toBeUndefined();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledWith(
      { component: 'guild-events', err: expect.any(Error) },
      'guild-events: partial message fetch failed',
    );
  });
});

describe('handleMessageUpdate relevance guards', () => {
  const edited = (fields: Record<string, unknown>) =>
    ({
      content: 'after',
      guild: { name: 'g' },
      guildId: 'g',
      author: { bot: false },
      partial: true,
      ...fields,
    }) as unknown as Message;

  it.each([
    { name: 'missing old content', before: { content: null }, after: {} },
    { name: 'missing new content', before: {}, after: { content: undefined } },
    { name: 'unchanged content', before: { content: 'after' }, after: {} },
    { name: 'no guild', before: {}, after: { guild: null } },
    { name: 'an unknown author', before: { author: null }, after: {} },
    { name: 'a bot author', before: {}, after: { author: { bot: true } } },
  ])('ignores an edit with $name', async ({ before, after }) => {
    const getChannel = vi.fn();
    const fetch = vi.fn();
    await handleMessageUpdate(
      {
        registry: { getChannel } as never,
        policy: { isSuppressed: vi.fn() } as never,
        onboardingPort: {} as never,
        logger: {} as never,
        cache: undefined,
      },
      {} as never,
      edited({ content: 'before', fetch, ...before }),
      edited({ fetch, ...after }),
    );
    expect(fetch).not.toHaveBeenCalled();
    expect(getChannel).not.toHaveBeenCalled();
  });
});
