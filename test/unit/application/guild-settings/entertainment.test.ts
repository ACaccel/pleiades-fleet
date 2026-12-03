import { describe, expect, it } from 'vitest';
import {
  EntertainmentGate,
  entertainmentCommandFor,
  entertainmentCommandName,
} from '../../../../src/application/guild-settings/entertainment';
import {
  defaultGuildSettings,
  FEATURES,
  type GuildSettingsRuntime,
  type OperatorCapabilities,
} from '../../../../src/core/guild-settings';
import {
  buildChatInputInteraction,
  buildUserContextMenuInteraction,
} from '../../../fixtures/discord/interaction-builder';

const capabilities: OperatorCapabilities = {
  features: Object.fromEntries(
    FEATURES.map((name) => [name, true]),
  ) as OperatorCapabilities['features'],
  socialProviders: [],
  maxRandomProbability: 1,
  minCooldownSeconds: 0,
  maxPreviewUrls: 5,
};
const settings = () => {
  const value = defaultGuildSettings(capabilities);
  value.entertainment.gay.cooldownSeconds = 10;
  const runtime: GuildSettingsRuntime = {
    get: (guildId) => ({
      botId: 'bot',
      guildId,
      revision: 0,
      settings: value,
      audit: [],
      lastOperationId: 'seed',
    }),
    isEnabled: () => true,
  };
  return { value, runtime };
};

describe('guild entertainment access', () => {
  it('isolates cooldowns by guild, member, command and application instance', () => {
    const { runtime } = settings();
    let now = 0;
    const gate = new EntertainmentGate(() => now);
    expect(gate.check(runtime, 'g1', 'u1', 'gay')).toEqual({ allowed: true });
    expect(gate.check(runtime, 'g1', 'u1', 'gay')).toEqual({
      allowed: false,
      reason: 'cooldown',
      seconds: 10,
    });
    expect(gate.check(runtime, 'g2', 'u1', 'gay')).toEqual({ allowed: true });
    expect(gate.check(runtime, 'g1', 'u2', 'gay')).toEqual({ allowed: true });
    expect(gate.check(runtime, 'g1', 'u1', 'give_score')).toEqual({ allowed: true });
    expect(new EntertainmentGate(() => now).check(runtime, 'g1', 'u1', 'gay')).toEqual({
      allowed: true,
    });
    now = 10000;
    expect(gate.check(runtime, 'g1', 'u1', 'gay')).toEqual({ allowed: true });
  });
  it('applies saved switches and zero cooldown without reserving a slot', () => {
    const { runtime, value } = settings();
    const gate = new EntertainmentGate();
    value.entertainment.gay.enabled = false;
    expect(gate.check(runtime, 'g1', 'u1', 'gay')).toEqual({ allowed: false, reason: 'disabled' });
    value.entertainment.gay.enabled = true;
    value.entertainment.gay.cooldownSeconds = 0;
    expect(gate.check(runtime, 'g1', 'u1', 'gay')).toEqual({ allowed: true });
    expect(gate.check(runtime, 'g1', 'u1', 'gay')).toEqual({ allowed: true });
  });
  it('fails closed for missing snapshots and bounded cooldown storage', () => {
    const { runtime } = settings();
    const gate = new EntertainmentGate(() => 0, 1);
    expect(gate.check({ ...runtime, get: () => undefined }, 'g1', 'u1', 'gay')).toEqual({
      allowed: false,
      reason: 'disabled',
    });
    expect(gate.check(runtime, 'g1', 'u1', 'gay')).toEqual({ allowed: true });
    expect(gate.check(runtime, 'g1', 'u2', 'gay')).toEqual({
      allowed: false,
      reason: 'cooldown',
      seconds: 10,
    });
    expect(gate.check(runtime, 'g1', 'u1', 'gay')).toEqual({
      allowed: false,
      reason: 'cooldown',
      seconds: 10,
    });
  });
  it('sweeps expired cooldowns once a minute or when storage is full, not on every check', () => {
    const { runtime } = settings();
    let now = 0;
    const gate = new EntertainmentGate(() => now, 3);
    const stored = () => (gate as unknown as { deadlines: Map<string, number> }).deadlines.size;
    expect(gate.check(runtime, 'g1', 'u1', 'gay')).toEqual({ allowed: true });
    now = 20_000;
    expect(gate.check(runtime, 'g1', 'u2', 'gay')).toEqual({ allowed: true });
    expect(stored()).toBe(2);
    // u1 expired, the map has room and the minute has not passed: no sweep.
    expect(gate.check(runtime, 'g1', 'u1', 'gay')).toEqual({ allowed: true });
    expect(gate.check(runtime, 'g1', 'u3', 'gay')).toEqual({ allowed: true });
    expect(stored()).toBe(3);
    // Full: expired entries are swept before refusing.
    now = 40_000;
    expect(gate.check(runtime, 'g1', 'u4', 'gay')).toEqual({ allowed: true });
    expect(stored()).toBe(1);
    // u4 has expired, but the next sweep is a minute after the last one.
    now = 60_000;
    expect(gate.check(runtime, 'g1', 'u5', 'gay')).toEqual({ allowed: true });
    expect(stored()).toBe(2);
    now = 100_000;
    expect(gate.check(runtime, 'g1', 'u6', 'gay')).toEqual({ allowed: true });
    expect(stored()).toBe(1);
  });

  it('maps /fun subcommands onto their stored keys', () => {
    const fun = (subcommand: string | null) =>
      entertainmentCommandFor(buildChatInputInteraction({ commandName: 'fun', subcommand }));
    expect(fun('gay')).toBe('gay');
    expect(fun('score')).toBe('give_score');
    expect(fun('unknown')).toBeUndefined();
    expect(fun(null)).toBeUndefined();
    expect(
      entertainmentCommandFor(buildChatInputInteraction({ commandName: 'gay', subcommand: null })),
    ).toBeUndefined();
    expect(entertainmentCommandName('gay')).toBe('fun');
    expect(entertainmentCommandName('give_score')).toBe('fun');
    expect(entertainmentCommandName('menu_get_avatar')).toBe('menu_get_avatar');
  });

  it('maps the top-level /change_avatar command, never as a context menu', () => {
    expect(
      entertainmentCommandFor(
        buildChatInputInteraction({ commandName: 'change_avatar', subcommand: null }),
      ),
    ).toBe('change_avatar');
    expect(entertainmentCommandName('change_avatar')).toBe('change_avatar');
    const menu = buildUserContextMenuInteraction({
      commandName: 'change_avatar',
      targetUser: { id: 'u-2', displayName: 'target', avatarUrl: 'https://cdn.example/a.png' },
    });
    expect(entertainmentCommandFor(menu, 'change_avatar')).toBeUndefined();
  });

  it('uses canonical context command IDs and ignores unrelated interactions', () => {
    const command = buildUserContextMenuInteraction({
      commandName: 'Get user avatar URL',
      targetUser: { id: 'u-2', displayName: 'target', avatarUrl: 'https://cdn.example/a.png' },
    });
    expect(entertainmentCommandFor(command, 'menu_get_avatar')).toBe('menu_get_avatar');
    expect(entertainmentCommandFor(command, 'gay')).toBeUndefined();
    expect(entertainmentCommandFor(command, 'help')).toBeUndefined();
    const chat = buildChatInputInteraction({ commandName: 'fun', subcommand: 'gay' });
    expect(
      entertainmentCommandFor({
        ...chat,
        isChatInputCommand: () => false,
        isContextMenuCommand: () => false,
      } as typeof chat),
    ).toBeUndefined();
  });
});
