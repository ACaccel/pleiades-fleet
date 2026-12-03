/**
 * The rotation plugin keeps the server's name and icon when a rotation
 * starts, changes both to a random profile when due, restores them when the
 * rotation ends, survives a restart through its state files and backs off
 * after a failed edit instead of retrying every minute.
 */
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { TOKENS } from '../../../../src/bot/tokens';
import type { GuildSettings, GuildSettingsSnapshot } from '../../../../src/core/guild-settings';
import { createFakeClock } from '../../../../src/core/time';
import { GuildImageStore } from '../../../../src/infra/guild-images/store';
import { createProfileRotationPlugin } from '../../../../src/plugins/profile-rotation';
import { buildPluginContext, spyLogger } from '../../../fixtures/runtime';
import { buildFakeClient } from '../../../fixtures/discord/client-builder';

const BOT = '100000000000000001';
const GUILD = '200000000000000001';
const PNG = (marker: number) =>
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, marker]);
const MINUTE = 60_000;
const START = Date.UTC(2026, 3, 1, 4);

const roots: string[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

const setup = async (options: { readonly manage?: boolean; readonly icon?: boolean } = {}) => {
  const root = await mkdtemp(path.join(tmpdir(), 'rotation-'));
  roots.push(root);
  const download = vi.fn(async () => PNG(0));
  const images = new GuildImageStore(BOT, { root, download });
  const profiles = [
    { name: 'Spring', iconFile: await images.save('guild-profiles', GUILD, PNG(1)) },
    { name: 'Summer', iconFile: await images.save('guild-profiles', GUILD, PNG(2)) },
  ];
  let rotation: GuildSettings['profileRotation'] = {
    enabled: true,
    minIntervalMinutes: 10,
    maxIntervalMinutes: 10,
    startDate: null,
    endDate: null,
    profiles,
  };
  const settings = {
    get: () => ({ settings: { profileRotation: rotation } }) as unknown as GuildSettingsSnapshot,
    images,
  };
  const edits: { name?: string; icon?: Buffer | null }[] = [];
  const edit = vi.fn(async (data: { name?: string; icon?: Buffer | null }) => {
    edits.push(data);
    if (data.name !== undefined) guild.name = data.name;
  });
  const guild = {
    id: GUILD,
    name: 'Home',
    iconURL: () =>
      options.icon === false ? null : `https://cdn.discordapp.com/icons/${GUILD}/x.png`,
    members: { me: { permissions: { has: () => options.manage ?? true } } },
    edit,
  };
  const client = buildFakeClient({ guilds: { cache: new Map([[GUILD, guild]]) } });
  const clock = createFakeClock(START);
  const logger = spyLogger();
  const ctx = buildPluginContext({ clock, logger, services: [[TOKENS.DiscordClient, client]] });
  const plugin = createProfileRotationPlugin({
    settings,
    timeZone: () => 'Asia/Taipei',
    random: () => 0,
  });
  const directory = images.directory('guild-profiles', GUILD);
  const check = () => plugin.onGuildDatabaseReady!(ctx, GUILD);
  return {
    plugin,
    settings,
    ctx,
    clock,
    logger,
    guild,
    edit,
    edits,
    download,
    directory,
    check,
    set: (patch: Partial<GuildSettings['profileRotation']>) => {
      rotation = { ...rotation, ...patch };
    },
  };
};

describe('profile rotation plugin', () => {
  it('keeps the original on start, rotates when due and restores when turned off', async () => {
    vi.useFakeTimers();
    const h = await setup();

    await h.plugin.onReady!(h.ctx);
    expect(h.download).toHaveBeenCalledWith(`https://cdn.discordapp.com/icons/${GUILD}/x.png`);
    expect(h.edit).not.toHaveBeenCalled();
    expect(await readdir(h.directory)).toEqual(
      expect.arrayContaining(['original-icon', 'state.json']),
    );

    h.clock.advance(10 * MINUTE);
    await h.check();
    expect(h.edits).toEqual([{ name: 'Spring', icon: PNG(1), reason: 'Profile rotation' }]);
    h.clock.advance(10 * MINUTE);
    await h.check();
    expect(h.edits.at(-1)).toMatchObject({ name: 'Summer', icon: PNG(2) });

    h.set({ enabled: false });
    await h.check();
    expect(h.edits.at(-1)).toEqual({
      name: 'Home',
      icon: PNG(0),
      reason: 'Profile rotation ended',
    });
    expect(await readdir(h.directory)).not.toContain('state.json');
    expect(await readdir(h.directory)).not.toContain('original-icon');
    await h.plugin.onShutdown!(h.ctx);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('continues a rotation after a restart from its state files', async () => {
    const h = await setup();
    await h.check();
    await h.plugin.onShutdown!(h.ctx);
    const restarted = createProfileRotationPlugin({
      settings: h.settings,
      timeZone: () => 'Asia/Taipei',
      random: () => 0,
    });
    await restarted.onGuildDatabaseReady!(h.ctx, GUILD);
    expect(h.edit).not.toHaveBeenCalled();
    h.clock.advance(10 * MINUTE);
    await restarted.onGuildDatabaseReady!(h.ctx, GUILD);
    expect(h.edits).toEqual([{ name: 'Spring', icon: PNG(1), reason: 'Profile rotation' }]);
    expect(h.download).toHaveBeenCalledTimes(1);
  });

  it('restores a server without an icon by clearing the icon', async () => {
    const h = await setup({ icon: false });
    await h.check();
    h.set({ endDate: '2026-03-31' });
    await h.check();
    expect(h.download).not.toHaveBeenCalled();
    expect(h.edits).toEqual([{ name: 'Home', icon: null, reason: 'Profile rotation ended' }]);
  });

  it('backs off after a failed edit instead of retrying every check', async () => {
    const h = await setup();
    await h.check();
    h.edit.mockRejectedValueOnce(new Error('rate limited'));
    h.clock.advance(10 * MINUTE);
    await h.check();
    expect(h.edit).toHaveBeenCalledTimes(1);
    expect(h.logger.warn).toHaveBeenCalled();

    h.clock.advance(9 * MINUTE);
    await h.check();
    expect(h.edit).toHaveBeenCalledTimes(1);
    h.clock.advance(MINUTE);
    await h.check();
    expect(h.edit).toHaveBeenCalledTimes(2);
  });

  it('makes no edit without Manage Server and waits before trying again', async () => {
    const h = await setup({ manage: false });
    await h.check();
    h.clock.advance(10 * MINUTE);
    await h.check();
    await h.check();
    expect(h.edit).not.toHaveBeenCalled();
    expect(h.logger.warn).toHaveBeenCalledTimes(1);
  });

  it('logs and backs off when its state file is unreadable', async () => {
    const h = await setup();
    await h.check();
    await writeFile(path.join(h.directory, 'state.json'), '{"broken":');
    await h.check();
    await h.check();
    expect(h.logger.error).toHaveBeenCalledTimes(1);
    expect(h.edit).not.toHaveBeenCalled();
  });

  it('does nothing without settings or before a server opts in', async () => {
    const h = await setup();
    h.set({ enabled: false });
    await h.check();
    expect(await readdir(h.directory)).not.toContain('state.json');
    const none = createProfileRotationPlugin({ settings: undefined, timeZone: () => 'UTC' });
    await expect(none.onGuildDatabaseReady!(h.ctx, GUILD)).resolves.toBeUndefined();
    await expect(none.onShutdown!(h.ctx)).resolves.toBeUndefined();
  });
});
