import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

interface Font {
  name: string;
  url: string;
  sha256: string;
  maxBytes: number;
}
interface FontsModule {
  FONTS: readonly Font[];
  fontDirectory(root?: string, environment?: NodeJS.ProcessEnv): string;
  installFonts(options: {
    directory: string;
    fonts?: readonly Font[];
    fetchFont: (url: URL, destination: string, maxBytes: number) => Promise<void>;
  }): Promise<string>;
}
interface DownloadModule {
  httpsDownload(
    url: URL,
    destination: string,
    options: { hosts: readonly string[]; maxBytes: number; label: string },
  ): Promise<void>;
}

let fonts: FontsModule;
let download: DownloadModule;
let directory: string;
const content = 'font bytes';
const font: Font = {
  name: 'Fixture.ttf',
  url: 'https://raw.githubusercontent.com/example/fonts/v1/Fixture.ttf',
  sha256: createHash('sha256').update(content).digest('hex'),
  maxBytes: 1024,
};

beforeAll(async () => {
  fonts = (await import(pathToFileURL(resolve('scripts/setup-fonts.mjs')).href)) as FontsModule;
  download = (await import(
    pathToFileURL(resolve('scripts/https-download.mjs')).href
  )) as DownloadModule;
});
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'pleiades-fonts-'));
});
afterEach(() => rmSync(directory, { recursive: true, force: true }));

describe('font setup', () => {
  it('pins both Canvas fonts to GitHub release URLs with SHA-256 digests', () => {
    expect(fonts.FONTS.map((entry) => entry.name)).toEqual([
      'NotoSansCJKtc-VF.ttf',
      'NotoColorEmoji.ttf',
    ]);
    for (const entry of fonts.FONTS) {
      expect(new URL(entry.url).hostname).toBe('raw.githubusercontent.com');
      expect(entry.sha256).toMatch(/^[a-f0-9]{64}$/);
    }
  });

  it('installs a verified font readable by others and keeps it on the next run', async () => {
    const requested: string[] = [];
    const fetchFont = async (url: URL, destination: string) => {
      requested.push(url.href);
      writeFileSync(destination, content);
    };
    await fonts.installFonts({ directory, fonts: [font], fetchFont });
    await fonts.installFonts({ directory, fonts: [font], fetchFont });
    expect(requested).toEqual([font.url]);
    expect(readFileSync(join(directory, font.name), 'utf8')).toBe(content);
    expect(statSync(join(directory, font.name)).mode & 0o777).toBe(0o644);
    expect(readdirSync(directory)).toEqual([font.name]);
  });

  it('replaces an altered font and refuses a download with the wrong digest', async () => {
    writeFileSync(join(directory, font.name), 'tampered');
    await fonts.installFonts({
      directory,
      fonts: [font],
      fetchFont: async (_url, destination) => writeFileSync(destination, content),
    });
    expect(readFileSync(join(directory, font.name), 'utf8')).toBe(content);

    rmSync(join(directory, font.name));
    await expect(
      fonts.installFonts({
        directory,
        fonts: [font],
        fetchFont: async (_url, destination) => writeFileSync(destination, 'wrong'),
      }),
    ).rejects.toThrow('Fixture.ttf SHA-256 verification failed.');
    expect(existsSync(join(directory, font.name))).toBe(false);
    expect(readdirSync(directory)).toEqual([]);
  });

  it('uses an absolute PLEIADES_FONT_DIR, else .fonts in the checkout', () => {
    expect(fonts.fontDirectory('/repo', {})).toBe('/repo/.fonts');
    expect(fonts.fontDirectory('/repo', { PLEIADES_FONT_DIR: '/srv/fonts' })).toBe('/srv/fonts');
    expect(() => fonts.fontDirectory('/repo', { PLEIADES_FONT_DIR: 'fonts' })).toThrow(
      'must be an absolute path',
    );
  });

  it('downloads only over HTTPS from an allowed host', async () => {
    const options = { hosts: ['raw.githubusercontent.com'], maxBytes: 10, label: 'Font' };
    await expect(
      download.httpsDownload(
        new URL('http://raw.githubusercontent.com/a'),
        join(directory, 'a'),
        options,
      ),
    ).rejects.toThrow('Font downloads must use the official HTTPS host.');
    await expect(
      download.httpsDownload(new URL('https://example.com/a'), join(directory, 'a'), options),
    ).rejects.toThrow('official HTTPS host');
  });
});
