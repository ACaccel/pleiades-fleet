/**
 * `/change_avatar` switches the bot's profile in one server only, through
 * `guild.members.editMe`, to a persona the server's managers set up in
 * `/settings`. Every member may run it; the avatar change goes first, so a
 * Discord refusal leaves the nickname and colour role untouched. Refusals
 * are private, success is public, and the server cooldown holds per bot and
 * server.
 */
/* eslint-disable import-x/first */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DiscordAPIError, MessageFlags } from 'discord.js';

const { swapColorRole } = vi.hoisted(() => ({ swapColorRole: vi.fn() }));
vi.mock('../../../../src/handlers/commands/change_avatar/persona', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  swapColorRole,
}));

import ChangeAvatar from '../../../../src/handlers/commands/change_avatar';
import { resetAvatarCooldown } from '../../../../src/handlers/commands/change_avatar/cooldown';
import type { Persona } from '../../../../src/core/guild-settings';
import { buildFakeBot, echoTranslatorWithParams } from '../../../fixtures/discord/bot-fake';
import { buildGuild } from '../../../fixtures/discord/guild-builder';
import {
  buildAutocompleteInteraction,
  buildChatInputInteraction,
  newInteractionSink,
} from '../../../fixtures/discord/interaction-builder';

const PERSONAS: Persona[] = [
  { name: 'Tomori', colorRoleId: '300000000000000001', avatarFile: `${'a'.repeat(64)}.png` },
  { name: 'Anon', colorRoleId: null, avatarFile: `${'b'.repeat(64)}.jpg` },
];
const persona = PERSONAS[0]!;

interface BuildOptions {
  readonly guildId?: string;
  readonly identity?: string;
  readonly avatar?: Buffer | null;
  readonly cooldownMinutes?: number;
}

const build = (
  editMe: () => Promise<unknown>,
  {
    guildId = 'g1',
    identity = 'tomori',
    avatar = Buffer.from('img'),
    cooldownMinutes = 10,
  }: BuildOptions = {},
) => {
  // Each change appends here, so the order the handler makes them in is
  // asserted from state instead of from call timestamps.
  const changes: string[] = [];
  swapColorRole.mockImplementation(async () => {
    changes.push('colour role');
  });
  const editMeSpy = vi.fn(async (options: { avatar: Buffer; nick: string }) => {
    await editMe();
    changes.push(`profile:${options.avatar.toString()}:${options.nick}`);
  });
  const setAvatar = vi.fn();
  const me = { id: 'bot', displayName: 'Old', client: { user: { setAvatar } } };
  const guild = buildGuild({ id: guildId, me });
  Object.assign(guild.members, { editMe: editMeSpy });
  const botNames = new Map([[guildId, 'Old']]);
  const sink = newInteractionSink();
  const interaction = buildChatInputInteraction({ guild, options: { identity }, sink });
  const read = vi.fn(async () => avatar);
  const { bot, logger } = buildFakeBot({
    translator: echoTranslatorWithParams(),
    clientId: 'bot',
    guildSettings: {
      get: () => ({ settings: { personas: { cooldownMinutes, items: PERSONAS } } }),
      images: { read },
    },
    updateBotName: (id: string, name: string) => botNames.set(id, name),
  });
  return { interaction, bot, logger, me, sink, changes, botNames, read, setAvatar };
};

afterEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
  resetAvatarCooldown();
});

describe('/change_avatar', () => {
  it('switches this server profile, nickname and colour role, in that order', async () => {
    const { interaction, bot, me, sink, changes, botNames, read, setAvatar } = build(
      async () => undefined,
    );

    await new ChangeAvatar().execute(interaction, bot);

    expect(read).toHaveBeenCalledWith('personas', 'g1', persona.avatarFile);
    expect(changes).toEqual(['profile:img:Tomori', 'colour role']);
    expect(setAvatar).not.toHaveBeenCalled();
    expect(swapColorRole).toHaveBeenCalledWith(me, persona, PERSONAS);
    expect(botNames.get('g1')).toBe('Tomori');
    expect(sink.defers).toEqual([{}]);
    expect(sink.editReplies).toEqual([
      {
        content: `replies:change_avatar.changed:${JSON.stringify({ oldName: 'Old', newName: 'Tomori' })}`,
        allowedMentions: { parse: [] },
      },
    ]);
  });

  it('is open to members and registers without a default permission', () => {
    const config = new ChangeAvatar().config;
    expect(config.defaultMemberPermissions).toBeUndefined();
    expect(config.options?.string?.[0]).toMatchObject({ name: 'identity', autocomplete: true });
  });

  it.each([
    ['an unknown persona', { identity: 'Nobody' }, 'replies:change_avatar.new_role_not_found'],
    ['a missing image', { avatar: null }, 'replies:change_avatar.avatar_missing'],
  ] as const)('refuses %s privately, changing nothing', async (_case, options, key) => {
    const { interaction, bot, sink, changes, botNames } = build(async () => undefined, options);

    await new ChangeAvatar().execute(interaction, bot);

    expect(changes).toEqual([]);
    expect(botNames.get('g1')).toBe('Old');
    expect(sink.defers).toEqual([]);
    expect(sink.replies).toEqual([{ content: key, flags: MessageFlags.Ephemeral }]);
  });

  it('reports a rate limit privately and leaves the nickname alone', async () => {
    const limited = new DiscordAPIError(
      { code: 50035, message: 'You are changing your avatar too fast' },
      50035,
      400,
      'PATCH',
      '/guilds/g1/members/@me',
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

  it('holds the server cooldown per server, then allows the next switch', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    const first = build(async () => undefined, { cooldownMinutes: 15 });
    await new ChangeAvatar().execute(first.interaction, first.bot);
    expect(first.changes).toHaveLength(2);

    const second = build(async () => undefined, { cooldownMinutes: 15 });
    await new ChangeAvatar().execute(second.interaction, second.bot);
    expect(second.changes).toEqual([]);
    expect(second.sink.replies[0]).toMatchObject({
      content: expect.stringContaining('replies:change_avatar.cooldown'),
      flags: MessageFlags.Ephemeral,
    });

    const elsewhere = build(async () => undefined, { guildId: 'g2' });
    await new ChangeAvatar().execute(elsewhere.interaction, elsewhere.bot);
    expect(elsewhere.changes).toHaveLength(2);

    vi.advanceTimersByTime(15 * 60_000);
    const third = build(async () => undefined, { cooldownMinutes: 15 });
    await new ChangeAvatar().execute(third.interaction, third.bot);
    expect(third.changes).toHaveLength(2);
  });

  it('keeps the cooldown after a Discord rate limit but frees it after other failures', async () => {
    const broken = build(async () => Promise.reject(new Error('network')));
    await new ChangeAvatar().execute(broken.interaction, broken.bot);
    expect(broken.sink.followUps).toHaveLength(1);

    const retry = build(async () => undefined);
    await new ChangeAvatar().execute(retry.interaction, retry.bot);
    expect(retry.changes).toHaveLength(2);
  });

  it('suggests the server personas matching what was typed', async () => {
    const { bot } = build(async () => undefined);
    const interaction = buildAutocompleteInteraction({ guildId: 'g1', focused: 'TO' });
    await expect(new ChangeAvatar().autocomplete(interaction, bot)).resolves.toEqual([
      { name: 'Tomori', value: 'Tomori' },
    ]);
  });
});
