/**
 * Install the two Canvas fonts into `.fonts/` (or `PLEIADES_FONT_DIR`): pinned
 * upstream releases, verified by SHA-256 and published atomically. A font that
 * is already present with the expected hash is kept.
 *
 *   node scripts/setup-fonts.mjs    prints the font directory
 */
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { chmod, mkdir, mkdtemp, rename, rm } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { httpsDownload } from './https-download.mjs';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** Upstream releases of the fonts Conda used to provide (same files, same hashes). */
export const FONTS = [
  {
    name: 'NotoSansCJKtc-VF.ttf',
    // Noto Sans CJK 2.004, OFL-1.1.
    url: 'https://raw.githubusercontent.com/notofonts/noto-cjk/Sans2.004/Sans/Variable/TTF/NotoSansCJKtc-VF.ttf',
    sha256: '6b40dd16cf1b73b5a7a0ed2472d641b60e3e85e87211abd20009f67d841425da',
    maxBytes: 64 * 1024 * 1024,
  },
  {
    name: 'NotoColorEmoji.ttf',
    // Noto Color Emoji 2.034 (CBDT bitmaps), OFL-1.1.
    url: 'https://raw.githubusercontent.com/googlefonts/noto-emoji/v2.034/fonts/NotoColorEmoji.ttf',
    sha256: 'bf2a8506b80614ba190a34c7b037af1269a7d614fe9f3b613cc15cdeec6f814b',
    maxBytes: 32 * 1024 * 1024,
  },
];

const download = (url, destination, maxBytes) =>
  httpsDownload(url, destination, {
    hosts: ['raw.githubusercontent.com'],
    maxBytes,
    label: 'Font',
  });

/** The font directory: `PLEIADES_FONT_DIR` when set (absolute), otherwise `<root>/.fonts`. */
export function fontDirectory(root = projectRoot, environment = process.env) {
  const configured = environment.PLEIADES_FONT_DIR;
  if (configured !== undefined && configured !== '') {
    if (!isAbsolute(configured)) throw new Error('PLEIADES_FONT_DIR must be an absolute path.');
    return configured;
  }
  return join(root, '.fonts');
}

async function sha256(file) {
  const hash = createHash('sha256');
  try {
    for await (const chunk of createReadStream(file)) hash.update(chunk);
  } catch (error) {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  }
  return hash.digest('hex');
}

/** Install every missing or altered font into `directory`; returns the directory. */
export async function installFonts({
  directory = fontDirectory(),
  fonts = FONTS,
  fetchFont = download,
} = {}) {
  await mkdir(directory, { recursive: true, mode: 0o755 });
  for (const font of fonts) {
    const target = join(directory, font.name);
    if ((await sha256(target)) === font.sha256) continue;
    const temporary = await mkdtemp(join(directory, '.font-download-'));
    try {
      const staged = join(temporary, font.name);
      await fetchFont(new URL(font.url), staged, font.maxBytes);
      if ((await sha256(staged)) !== font.sha256) {
        throw new Error(`${font.name} SHA-256 verification failed.`);
      }
      await chmod(staged, 0o644);
      await rename(staged, target);
    } finally {
      await rm(temporary, { recursive: true, force: true });
    }
  }
  return directory;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  installFonts()
    .then((directory) => process.stdout.write(`${directory}\n`))
    .catch((error) => {
      process.stderr.write(`${error.message}\n`);
      process.exitCode = 1;
    });
}
