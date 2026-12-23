/**
 * Assemble `.release/`, the self-contained tree LCM (or any host) runs with
 * `node bin/start.cjs <bot>`: the type-checked JavaScript compiled from `src/`,
 * production dependencies, Canvas fonts and the launcher. Needs only the pinned
 * Node major and its bundled npm on PATH, plus network access for `npm ci`; it
 * runs no tests (CI gates those). A checkout without `node_modules` (a fresh
 * LCM build) first installs the lockfile without install scripts, which is
 * enough for the compiler.
 *
 * Fonts come from `$LCM_INPUTS_DIR/fonts` when that variable is set; otherwise
 * from `$PLEIADES_FONT_DIR`, `.fonts` (written by `scripts/setup-fonts.mjs`) or a
 * checkout's older `.conda-fonts/fonts`. Both fonts are OFL-1.1, which requires
 * the license to travel with every copy, so the tracked `LICENSES/OFL-1.1.txt`
 * (the text both upstream releases ship) is copied beside them whatever the
 * font source.
 */
import { spawn } from 'node:child_process';
import {
  copyFile,
  cp,
  lstat,
  mkdir,
  readdir,
  readFile,
  readlink,
  realpath,
  rm,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import bots from '../bin/bots.cjs';
import { compile, verifyRequires } from './compile.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const output = join(root, '.release');
const BOTS = bots.listBots(root);
const FILES = ['package.json', 'package-lock.json'];
const DIRECTORIES = ['bin', 'assets'];
const FONT_FILES = ['NotoSansCJKtc-VF.ttf', 'NotoColorEmoji.ttf'];
const FONT_LICENSE = 'OFL-1.1.txt';
/** Operator-owned files that live beside the sources in a local checkout. */
const OPERATOR_FILES = /^(?:\.env(?:\..*)?|config\.json|avatar_url_list\.txt|remove_list\.txt)$/;

function log(message) {
  process.stdout.write(`release: ${message}\n`);
}

function run(command, args, options) {
  return new Promise((resolveRun, reject) => {
    const child = spawn(command, args, { stdio: 'inherit', ...options });
    child.once('error', reject);
    child.once('close', (code, signal) => {
      if (code === 0) resolveRun();
      else reject(new Error(`${command} ${args.join(' ')} failed (${signal ?? `exit ${code}`})`));
    });
  });
}

async function requireNodeMajor() {
  const expected = (await readFile(join(root, '.nvmrc'), 'utf8')).trim().split('.')[0];
  const actual = process.versions.node.split('.')[0];
  if (actual !== expected) {
    throw new Error(`Node ${expected} is required (found ${process.versions.node}).`);
  }
}

async function fontSource() {
  // An explicitly provided input must not silently fall back to another source.
  const candidates = process.env.LCM_INPUTS_DIR
    ? [join(process.env.LCM_INPUTS_DIR, 'fonts')]
    : [
        process.env.PLEIADES_FONT_DIR,
        join(root, '.fonts'),
        join(root, '.conda-fonts', 'fonts'),
      ].filter(Boolean);
  for (const candidate of candidates) {
    if (!isAbsolute(candidate)) throw new Error(`Font directory must be absolute: ${candidate}`);
    const present = await Promise.all(
      FONT_FILES.map((name) =>
        lstat(join(candidate, name)).then(
          () => true,
          () => false,
        ),
      ),
    );
    if (present.every(Boolean)) return candidate;
  }
  throw new Error(
    `Fonts not found; ${FONT_FILES.join(' and ')} must exist in ${candidates.join(' or ')}.`,
  );
}

/** The compiler and type packages come from the checkout's own dev install. */
async function ensureCompiler() {
  const present = await lstat(join(root, 'node_modules', 'typescript', 'package.json')).then(
    () => true,
    () => false,
  );
  if (present) return;
  log('npm ci --ignore-scripts (compiler only)');
  await run('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: root });
}

async function copySources() {
  await mkdir(output, { recursive: true });
  log('compile src/ to dist/');
  await compile(join(output, 'dist'));
  await verifyRequires(join(output, 'dist'));
  for (const file of FILES) await copyFile(join(root, file), join(output, file));
  for (const directory of DIRECTORIES) {
    await cp(join(root, directory), join(output, directory), {
      recursive: true,
      // Symlinks in a local checkout point at operator files outside the tree.
      filter: async (source) =>
        !OPERATOR_FILES.test(basename(source)) && !(await lstat(source)).isSymbolicLink(),
    });
  }
  const fonts = await fontSource();
  log(`fonts from ${fonts}`);
  await mkdir(join(output, 'fonts'));
  for (const name of FONT_FILES) await copyFile(join(fonts, name), join(output, 'fonts', name));
  await copyFile(join(root, 'LICENSES', FONT_LICENSE), join(output, 'fonts', FONT_LICENSE));
}

/** Fail on a link that is absolute, dangling or leaving the release, and on operator files. */
async function assertClean() {
  const base = await realpath(output);
  async function visit(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      const inModules = relative(output, path).split(sep).includes('node_modules');
      if (!inModules && OPERATOR_FILES.test(entry.name)) {
        throw new Error(`Release contains an operator file: ${relative(output, path)}`);
      }
      if (entry.isSymbolicLink()) {
        const target = await readlink(path);
        const resolved = await realpath(path).catch(() => {
          throw new Error(`Release link is dangling: ${relative(output, path)} -> ${target}`);
        });
        if (isAbsolute(target) || (resolved !== base && !resolved.startsWith(base + sep))) {
          throw new Error(
            `Release link leaves the release: ${relative(output, path)} -> ${target}`,
          );
        }
      } else if (entry.isDirectory()) {
        await visit(path);
      }
    }
  }
  await visit(output);
}

async function main() {
  await requireNodeMajor();
  await ensureCompiler();
  await rm(output, { recursive: true, force: true });
  await copySources();
  log('npm ci --omit=dev');
  await run('npm', ['ci', '--omit=dev', '--no-audit', '--no-fund'], { cwd: output });
  await assertClean();
  // Load every bot from a foreign working directory: proves the release is
  // self-contained, with native Canvas and the fonts usable.
  const env = { PATH: process.env.PATH, HOME: process.env.HOME };
  for (const bot of BOTS) {
    log(`check ${bot}`);
    await run(process.execPath, [join(output, 'bin/start.cjs'), '--check', bot], {
      cwd: tmpdir(),
      env,
    });
  }
  log('assembled .release/');
}

main().catch((error) => {
  process.stderr.write(`release: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
