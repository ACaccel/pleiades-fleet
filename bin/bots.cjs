'use strict';

/**
 * The bot personalities of a source tree or release: every `src/bot/<name>/`
 * directory with an `index.ts` entry. The directories are the one list;
 * `bin/start.cjs` and `scripts/build-release.mjs` both read it from here.
 */

const { existsSync, readdirSync } = require('node:fs');
const path = require('node:path');

/** Sorted bot names under `<root>/src/bot`. */
function listBots(root) {
  const directory = path.join(root, 'src', 'bot');
  return readdirSync(directory, { withFileTypes: true })
    .filter(
      (entry) => entry.isDirectory() && existsSync(path.join(directory, entry.name, 'index.ts')),
    )
    .map((entry) => entry.name)
    .sort();
}

module.exports = { listBots };
