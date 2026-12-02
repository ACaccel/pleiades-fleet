'use strict';

/**
 * The bot personalities of a source tree or release: every `src/bot/<name>/`
 * directory with an `index.ts` entry, or, in a compiled release, every
 * `dist/bot/<name>/` directory with an `index.js` entry. The directories are
 * the one list; `scripts/build-release.mjs` reads the source layout and
 * `bin/start.cjs` the release layout.
 */

const { existsSync, readdirSync } = require('node:fs');
const path = require('node:path');

const LAYOUTS = {
  source: { directory: ['src', 'bot'], entry: 'index.ts' },
  release: { directory: ['dist', 'bot'], entry: 'index.js' },
};

/** Sorted bot names under `<root>/src/bot` (`source`) or `<root>/dist/bot` (`release`). */
function listBots(root, layout = 'source') {
  const shape = LAYOUTS[layout];
  if (shape === undefined) throw new Error(`unknown bot layout "${layout}"`);
  const directory = path.join(root, ...shape.directory);
  return readdirSync(directory, { withFileTypes: true })
    .filter(
      (entry) => entry.isDirectory() && existsSync(path.join(directory, entry.name, shape.entry)),
    )
    .map((entry) => entry.name)
    .sort();
}

module.exports = { listBots };
