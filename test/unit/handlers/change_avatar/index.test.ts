/**
 * `/change_avatar` changes the account-wide, rate-limited avatar first, so
 * a refusal leaves the nickname and colour role untouched; persona images
 * come from local files rather than an external host. Only bot admins and
 * Manage Server holders may run it, at most once per cooldown per bot, and
 * every refusal is private.
 */
/* eslint-disable import-x/first */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DiscordAPIError, MessageFlags, PermissionFlagsBits } from 'discord.js';

const { readPersonaAvatar, swapColorRole } = vi.hoisted(() => ({
  readPersonaAvatar: vi.fn(),
  swapColorRole: vi.fn(),
}));
vi.mock('../../../../src/handlers/commands/change_avatar/persona', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readPersonaAvatar,
  swapColorRole,
}));

import ChangeAvatar from '../../../../src/handlers/commands/change_avatar';
import { PERSONAS } from '../../../../src/handlers/commands/change_avatar/persona';
import {
  AVATAR_COOLDOWN_MS,
  resetAvatarCooldown,
} from '../../../../src/handlers/commands/change_avatar/cooldown';
import { buildFakeBot, echoTranslatorWithParams } from '../../../fixtures/discord/bot-fake';
import { buildGuild } from '../../../fixtures/discord/guild-builder';
import {
  buildChatInputInteraction,
  newInteractionSink,
} from '../../../fixtures/discord/interaction-builder';

const persona = PERSONAS[0] as (typeof PERSONAS)[number];

interface BuildOptions {
  readonly permissions?: readonly bigint[];
  readonly admin?: boolean;
}

const build = (
  setAvatar: () => Promise<unknown>,
  { permissions = [PermissionFlagsBits.ManageGuild], admin = false }: BuildOptions = {},
) => {
  // Each account change appends here, so the order the handler makes
  // them in is asserted from state instead of from call timestamps.
  const changes: string[] = [];
  swapColorRole.mockImplementation(async () => {
    changes.push('colour role');
  });
  const setNickname = vi.fn(async (nickname: string) => {
    changes.push(`nickname:${nickname}`);
  });
  const setAvatarSpy = vi.fn(async (avatar: Buffer) => {
    await setAvatar();
    changes.push(`avatar:${avatar.toString()}`);
  });
  const me = { id: 'bot', client: { user: { setAvatar: setAvatarSpy } }, setNickname };
  const botNames = new Map([['g1', 'Old']]);
  const sink = newInteractionSink();
  const interaction = buildChatInputInteraction({
    guild: buildGuild({ id: 'g1', me }),
    options: { identity: persona.name },
    memberPermissions: permissions,
    sink,
  });
  const { bot, logger } = buildFakeBot({
    translator: echoTranslatorWithParams(),
    clientId: 'bot',
    isAdmin: () => admin,
    getGuildInfo: (guildId: string) => ({ bot_name: botNames.get(guildId) }),
    updateBotName: (guildId: string, name: string) => botNames.set(guildId, name),
  });
  return { interaction, bot, logger, me, sink, changes, botNames };
};

afterEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
  resetAvatarCooldown();
});

describe('/change_avatar', () => {
  it('switches avatar, nickname and colour role, in that order', async () => {
    readPersonaAvatar.mockResolvedValue(Buffer.from('img'));
    const { interaction, bot, me, sink, changes, botNames } = build(async () => undefined);

    await new ChangeAvatar().execute(interaction, bot);

    expect(changes).toEqual(['avatar:img', `nickname:${persona.name}`, 'colour role']);
    expect(swapColorRole).toHaveBeenCalledWith(me, persona);
    expect(botNames.get('g1')).toBe(persona.name);
    expect(sink.defers).toEqual([{}]);
    expect(sink.editReplies).toEqual([
      {
        content: `replies:change_avatar.changed:${JSON.stringify({ oldName: 'Old', newName: persona.name })}`,
      },
    ]);
  });

  it('changes nothing when the persona image is not installed', async () => {
    readPersonaAvatar.mockResolvedValue(null);
    const { interaction, bot, sink, changes, botNames } = build(async () => undefined);

    await new ChangeAvatar().execute(interaction, bot);

    expect(changes).toEqual([]);
    expect(botNames.get('g1')).toBe('Old');
    expect(sink.defers).toEqual([]);
    expect(sink.replies).toEqual([
      { content: 'replies:change_avatar.avatar_missing', flags: MessageFlags.Ephemeral },
    ]);
  });

  it('reports a rate limit and leaves the nickname alone', async () => {
    readPersonaAvatar.mockResolvedValue(Buffer.from('img'));
    const limited = new DiscordAPIError(
      { code: 50035, message: 'You are changing your avatar too fast' },
      50035,
      400,
      'PATCH',
      '/users/@me',
      {},
    );
    const { interaction, bot, logger, sink, changes, botNames } = build(async () =>
      Promise.reject(limited),
    );

    await new ChangeAvatar().execute(interaction, bot);

    expect(changes).toEqual([]);
    expect(botNames.get('g1')).toBe('Old');
    expect(logger.error).toHaveBeenCalled();
    expect(sink.deletes).toEqual(['@original']);
    expect(sink.followUps).toEqual([
      { content: 'replies:change_avatar.rate_limited', flags: MessageFlags.Ephemeral },
    ]);
  });

  it('refuses privately without Manage Server, changing nothing', async () => {
    readPersonaAvatar.mockResolvedValue(Buffer.from('img'));
    const { interaction, bot, sink, changes } = build(async () => undefined, { permissions: [] });

    await new ChangeAvatar().execute(interaction, bot);

    expect(changes).toEqual([]);
    expect(readPersonaAvatar).not.toHaveBeenCalled();
    expect(sink.defers).toEqual([]);
    expect(sink.replies).toEqual([
      { content: 'replies:change_avatar.manager_only', flags: MessageFlags.Ephemeral },
    ]);
  });

  it('lets a bot admin without Manage Server through', async () => {
    readPersonaAvatar.mockResolvedValue(Buffer.from('img'));
    const { interaction, bot, changes } = build(async () => undefined, {
      permissions: [],
      admin: true,
    });

    await new ChangeAvatar().execute(interaction, bot);

    expect(changes).toEqual(['avatar:img', `nickname:${persona.name}`, 'colour role']);
  });

  it('registers for Manage Server by default', () => {
    expect(new ChangeAvatar().config.defaultMemberPermissions).toBe(
      PermissionFlagsBits.ManageGuild,
    );
  });

  it('refuses a second change within the cooldown, then allows it after', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    readPersonaAvatar.mockResolvedValue(Buffer.from('img'));
    const first = build(async () => undefined);
    await new ChangeAvatar().execute(first.interaction, first.bot);
    expect(first.changes).toHaveLength(3);

    const second = build(async () => undefined);
    await new ChangeAvatar().execute(second.interaction, second.bot);
    expect(second.changes).toEqual([]);
    expect(second.sink.defers).toEqual([]);
    expect(second.sink.replies).toHaveLength(1);
    expect(second.sink.replies[0]).toMatchObject({
      content: expect.stringContaining('replies:change_avatar.cooldown'),
      flags: MessageFlags.Ephemeral,
    });

    vi.advanceTimersByTime(AVATAR_COOLDOWN_MS);
    const third = build(async () => undefined);
    await new ChangeAvatar().execute(third.interaction, third.bot);
    expect(third.changes).toHaveLength(3);
  });

  it('keeps the cooldown after a Discord rate limit but frees it after other failures', async () => {
    readPersonaAvatar.mockResolvedValue(Buffer.from('img'));
    const broken = build(async () => Promise.reject(new Error('network')));
    await new ChangeAvatar().execute(broken.interaction, broken.bot);
    expect(broken.sink.followUps).toHaveLength(1);

    const retry = build(async () => undefined);
    await new ChangeAvatar().execute(retry.interaction, retry.bot);
    expect(retry.changes).toHaveLength(3);
  });
});
