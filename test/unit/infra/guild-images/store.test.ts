import { mkdtemp, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  GUILD_IMAGE_MAX_BYTES,
  GuildImageError,
  GuildImageStore,
  downloadAttachment,
  imageExtension,
} from '../../../../src/infra/guild-images/store';

const BOT = '100000000000000001';
const GUILD = '200000000000000001';
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 1]);

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
const store = async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'guild-images-'));
  roots.push(root);
  return { root, images: new GuildImageStore(BOT, { root }) };
};

describe('imageExtension', () => {
  it('reads the type from the bytes', () => {
    expect(imageExtension(PNG)).toBe('png');
    expect(imageExtension(JPEG)).toBe('jpg');
    expect(imageExtension(Buffer.from('GIF89a....'))).toBe('gif');
    expect(imageExtension(Buffer.from('GIF87a....'))).toBe('gif');
    expect(imageExtension(Buffer.from('RIFF\0\0\0\0WEBPVP8 '))).toBe('webp');
  });
  it('refuses anything else, whatever it is called', () => {
    expect(
      imageExtension(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')),
    ).toBeUndefined();
    expect(imageExtension(Buffer.from('RIFF\0\0\0\0WAVE'))).toBeUndefined();
    expect(imageExtension(Buffer.alloc(0))).toBeUndefined();
  });
});

describe('GuildImageStore', () => {
  it('stores private files named by content under the bot and guild', async () => {
    const { root, images } = await store();
    const name = await images.save('personas', GUILD, PNG);
    expect(name).toMatch(/^[0-9a-f]{64}\.png$/);
    expect(await images.save('personas', GUILD, PNG)).toBe(name);
    const directory = path.join(root, 'personas', GUILD, BOT);
    expect(images.directory('personas', GUILD)).toBe(directory);
    expect(await readdir(directory)).toEqual([name]);
    expect((await stat(directory)).mode & 0o777).toBe(0o700);
    expect((await stat(path.join(directory, name))).mode & 0o777).toBe(0o600);
    expect(await images.read('personas', GUILD, name)).toEqual(PNG);
  });

  it('refuses oversized and unsupported bytes without writing', async () => {
    const { root, images } = await store();
    const huge = Buffer.concat([PNG, Buffer.alloc(GUILD_IMAGE_MAX_BYTES)]);
    await expect(images.save('personas', GUILD, huge)).rejects.toMatchObject({
      problem: 'too_large',
    });
    await expect(images.save('personas', GUILD, Buffer.from('text'))).rejects.toBeInstanceOf(
      GuildImageError,
    );
    expect(await readdir(root)).toEqual([]);
  });

  it('reads only stored names and treats a missing file as absent', async () => {
    const { images } = await store();
    expect(await images.read('personas', GUILD, '../../etc/passwd')).toBeNull();
    expect(await images.read('personas', GUILD, `${'0'.repeat(64)}.png`)).toBeNull();
    expect(() => images.directory('personas', '../x')).toThrow(/snowflake/);
  });

  it('prunes only unreferenced images older than the retention', async () => {
    const { images } = await store();
    const kept = await images.save('guild-profiles', GUILD, PNG);
    const old = await images.save('guild-profiles', GUILD, JPEG);
    const fresh = await images.save('guild-profiles', GUILD, Buffer.from('GIF89a'));
    const directory = images.directory('guild-profiles', GUILD);
    const past = new Date(Date.now() - 2 * 86_400_000);
    for (const name of [kept, old]) await utimes(path.join(directory, name), past, past);
    await writeFile(path.join(directory, 'state.json'), '{}');

    await images.prune('guild-profiles', GUILD, new Set([kept]), 86_400_000);

    expect((await readdir(directory)).sort()).toEqual([fresh, kept, 'state.json'].sort());
    await expect(images.prune('personas', GUILD, new Set(), 0)).resolves.toBeUndefined();
  });
});

describe('downloadAttachment', () => {
  it('fetches nothing outside the Discord attachment hosts', async () => {
    for (const url of ['https://example.com/a.png', 'http://127.0.0.1/a.png', 'not a url'])
      await expect(downloadAttachment(url)).rejects.toMatchObject({ problem: 'unavailable' });
  });
});
