/**
 * Documentation gate (`npm run docs:check`).
 *
 * Checks every tracked or untracked Markdown file for: broken relative links
 * and heading anchors, repository path tokens that no longer exist, line
 * budgets, bilingual twins and their language switchers, the root AGENTS.md
 * index of nested AGENTS.md files and `docs/agents/` docs, English-only agent
 * docs, and the owner map used by the pre-commit warning.
 *
 * CLI: `node scripts/check-docs.mjs [--root <dir>] [--owners-staged]`
 * `--owners-staged` prints non-blocking owner-doc warnings for the staged
 * paths and always exits 0.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, posix, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const IGNORE_MARKER = '<!-- docs-check: ignore-path -->';
const BUDGETS_FILE = 'docs/budgets.json';
const OWNERS_FILE = 'scripts/doc-owners.json';
const AGENT_DOCS_DIR = 'docs/agents';
const HAN = /\p{Script=Han}/u;

/** @typedef {{ file: string, line?: number, message: string }} Problem */

/** Line count as `wc -l` reports it. */
export function lineCount(text) {
  if (text === '') return 0;
  const count = text.split('\n').length;
  return text.endsWith('\n') ? count - 1 : count;
}

/**
 * Splits Markdown into lines tagged with fenced-code state and collects ATX headings.
 * @param {string} text
 */
export function scanMarkdown(text) {
  const lines = [];
  const headings = [];
  let fence = null;
  text.split(/\r?\n/).forEach((content, index) => {
    const line = index + 1;
    const open = /^ {0,3}(`{3,}|~{3,})/.exec(content);
    let fenced = fence !== null;
    if (fence === null && open) {
      fence = { char: open[1][0], length: open[1].length };
      fenced = true;
    } else if (fence !== null) {
      const close = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(content);
      if (close && close[1][0] === fence.char && close[1].length >= fence.length) fence = null;
    }
    lines.push({ text: content, line, fenced });
    if (!fenced) {
      const heading = /^ {0,3}(#{1,6})[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/.exec(content);
      if (heading) headings.push({ level: heading[1].length, text: heading[2], line });
    }
  });
  return { lines, headings };
}

/** GitHub heading slug; CJK letters are kept. */
export function slugify(heading) {
  return heading
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/[`*~]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}_\s-]/gu, '')
    .replace(/\s/g, '-');
}

/** All anchors a Markdown document exposes: heading slugs (deduplicated) and HTML ids. */
export function anchorsOf(text) {
  const anchors = new Set();
  const seen = new Map();
  for (const heading of scanMarkdown(text).headings) {
    const base = slugify(heading.text);
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    anchors.add(count === 0 ? base : `${base}-${count}`);
  }
  for (const match of text.matchAll(/<a\s[^>]*?(?:id|name)="([^"]+)"/gi)) {
    anchors.add(match[1].toLowerCase());
  }
  return anchors;
}

const blankCode = (line) =>
  line.replace(/(`+)(?:(?!\1)[\s\S])*?\1/g, (span) => ' '.repeat(span.length));

const INLINE_LINK = /!?\[(?:[^\]\\]|\\.)*\]\(\s*(<[^>]*>|[^)\s]*)(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g;
const REFERENCE_DEFINITION = /^ {0,3}\[(?!\^)[^\]]+\]:\s*(<[^>]*>|\S+)/;

/** Link targets outside fenced code and inline code spans. */
export function extractLinks(lines) {
  const links = [];
  for (const { text, line, fenced } of lines) {
    if (fenced) continue;
    const visible = blankCode(text);
    for (const match of visible.matchAll(INLINE_LINK)) {
      if (match[1]) links.push({ target: match[1].replace(/^<|>$/g, ''), line });
    }
    const definition = REFERENCE_DEFINITION.exec(visible);
    if (definition) links.push({ target: definition[1].replace(/^<|>$/g, ''), line });
  }
  return links;
}

const isExternal = (target) => /^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('//');

function decode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** Repository-relative POSIX path a link points to, or null for an external link. */
function resolveLink(fromFile, target) {
  if (isExternal(target)) return null;
  const hash = target.indexOf('#');
  const rawPath = (hash === -1 ? target : target.slice(0, hash)).replace(/\?.*$/, '');
  const anchor = hash === -1 ? '' : decode(target.slice(hash + 1));
  const pathPart = decode(rawPath);
  let base;
  if (pathPart === '') base = fromFile;
  else if (pathPart.startsWith('/')) base = pathPart.slice(1);
  else base = posix.join(posix.dirname(fromFile), pathPart);
  return { path: posix.normalize(base), anchor };
}

const MODULE_SUFFIXES = ['.ts', '.js', '.mjs', '.json', '/index.ts'];
const PATH_TOKEN = /(^|[\s`"'([])((?:src|test|scripts|tools|docs)\/[^\s`"')\]<>{}*|#:,]*)/g;

/** Repository path tokens in a line, truncated at placeholders. */
export function extractPathTokens(line) {
  const tokens = [];
  for (const match of line.matchAll(PATH_TOKEN)) {
    // A link target after `](` is resolved by the link check, relative to its document.
    if (match[1] === '(' && match.index > 0 && line[match.index - 1] === ']') continue;
    tokens.push(match[2].replace(/[.;]+$/, ''));
  }
  return tokens;
}

/** Converts a path glob (`**`, `*`, `?`) to an anchored RegExp. */
export function globToRegExp(glob) {
  let source = '';
  for (let i = 0; i < glob.length; i++) {
    const char = glob[i];
    if (char === '*' && glob[i + 1] === '*') {
      if (glob[i + 2] === '/') {
        source += '(?:.*/)?';
        i += 2;
      } else {
        source += '.*';
        i += 1;
      }
    } else if (char === '*') source += '[^/]*';
    else if (char === '?') source += '[^/]';
    else source += char.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${source}$`);
}

/** Owner entries whose globs match a repository path. */
export function matchOwners(owners, path) {
  return owners.owners.filter((entry) => entry.paths.some((glob) => globToRegExp(glob).test(path)));
}

/**
 * Staged non-doc paths none of whose owner docs is staged, grouped by owner-doc set.
 * @returns {{ paths: string[], docs: string[] }[]}
 */
export function ownerWarnings({ owners, staged }) {
  const stagedSet = new Set(staged);
  const groups = new Map();
  for (const path of staged) {
    if (path.endsWith('.md')) continue;
    const docs = [...new Set(matchOwners(owners, path).flatMap((entry) => entry.docs))].sort();
    if (docs.length === 0 || docs.some((doc) => stagedSet.has(doc))) continue;
    const key = docs.join('\n');
    const group = groups.get(key) ?? { paths: [], docs };
    group.paths.push(path);
    groups.set(key, group);
  }
  return [...groups.values()];
}

function formatOwnerWarning({ paths, docs }) {
  const shown = paths.slice(0, 3).join(', ');
  const more = paths.length > 3 ? ` (+${paths.length - 3} more)` : '';
  return `warning: ${shown}${more} changed without an owner doc; consider updating one of: ${docs.join(', ')}`;
}

function readJson(root, rel, problems) {
  const full = join(root, rel);
  if (!existsSync(full)) return undefined;
  try {
    return JSON.parse(readFileSync(full, 'utf8'));
  } catch (error) {
    problems.push({ file: rel, message: `invalid JSON: ${error.message}` });
    return undefined;
  }
}

/** Reads `scripts/doc-owners.json`; an absent file yields undefined. */
export function loadOwners(root, problems = []) {
  const owners = readJson(root, OWNERS_FILE, problems);
  if (owners === undefined) return undefined;
  const valid =
    Array.isArray(owners.owners) &&
    owners.owners.every(
      (entry) =>
        Array.isArray(entry?.paths) &&
        Array.isArray(entry?.docs) &&
        [...entry.paths, ...entry.docs].every((item) => typeof item === 'string'),
    );
  if (!valid) {
    problems.push({
      file: OWNERS_FILE,
      message: 'expected { "owners": [{ "paths": string[], "docs": string[] }] }',
    });
    return undefined;
  }
  return owners;
}

/** Reads `docs/budgets.json`; an absent file yields undefined. */
export function loadBudgets(root, problems = []) {
  const budgets = readJson(root, BUDGETS_FILE, problems);
  if (budgets === undefined) return undefined;
  const files = budgets.files;
  const valid =
    files !== null &&
    typeof files === 'object' &&
    Object.values(files).every((cfg) => Number.isInteger(cfg?.max) && cfg.max > 0);
  if (!valid) {
    problems.push({ file: BUDGETS_FILE, message: 'expected { "files": { path: { "max": n } } }' });
    return undefined;
  }
  return budgets;
}

/**
 * Traditional Chinese twin of a human doc: `README.md` -> `README.zh-TW.md`,
 * any other `p.md` -> `docs/zh-TW/<p without a leading docs/>.md`.
 */
export const twinOf = (file) =>
  file === 'README.md' ? 'README.zh-TW.md' : `docs/zh-TW/${file.replace(/^docs\//, '')}`;

/** Agent docs: every `AGENTS.md` and the Markdown files directly under `docs/agents/`. */
export const isAgentDoc = (file) =>
  posix.basename(file) === 'AGENTS.md' || posix.dirname(file) === AGENT_DOCS_DIR;

// Line 1 of a bilingual doc; the captured link target must resolve to the twin.
const ENGLISH_SWITCHER = /^English \| \[繁體中文\]\(([^)\s]+)\)$/;
const CHINESE_SWITCHER = /^\[English\]\(([^)\s]+)\) \| 繁體中文$/;

/**
 * Runs every documentation check.
 * `isIgnored` reports gitignored repository paths (operator-owned config), which docs may name
 * although they are absent from a clean checkout.
 * @param {{ root: string, files: string[], budgets?: object, owners?: object, isIgnored?: (rel: string) => boolean }} options
 * @returns {Problem[]}
 */
export function checkDocs({ root, files, budgets, owners, isIgnored = () => false }) {
  /** @type {Problem[]} */
  const problems = [];
  const cache = new Map();
  const read = (rel) => {
    if (!cache.has(rel)) {
      const full = join(root, rel);
      cache.set(
        rel,
        existsSync(full) && statSync(full).isFile() ? readFileSync(full, 'utf8') : null,
      );
    }
    return cache.get(rel);
  };
  const anchorCache = new Map();
  const anchors = (rel) => {
    if (!anchorCache.has(rel)) anchorCache.set(rel, anchorsOf(read(rel) ?? ''));
    return anchorCache.get(rel);
  };
  const report = (file, line, message) =>
    problems.push({ file, ...(line ? { line } : {}), message });

  const docs = [...new Set(files.map((f) => f.split('\\').join('/')))]
    .filter((f) => f.endsWith('.md'))
    .sort();

  for (const file of docs) {
    checkLinksAndPaths(file);
    checkAgentDocLanguage(file);
  }
  budgets ??= loadBudgets(root, problems);
  owners ??= loadOwners(root, problems);
  if (budgets) checkBudgets(budgets);
  checkWiring(docs);
  if (owners) checkOwnerDocs(owners);

  return problems.sort((a, b) => a.file.localeCompare(b.file) || (a.line ?? 0) - (b.line ?? 0));

  // Extension-less tokens such as the `src/bot/index` alias targets name a module, not a file.
  function pathExists(token) {
    const candidates = [token, ...MODULE_SUFFIXES.map((suffix) => token + suffix)];
    return candidates.some((candidate) => existsSync(join(root, candidate))) || isIgnored(token);
  }

  function checkLinksAndPaths(file) {
    const { lines } = scanMarkdown(read(file) ?? '');
    for (const { target, line } of extractLinks(lines)) {
      const resolved = resolveLink(file, target);
      if (resolved === null) continue;
      if (resolved.path.startsWith('..')) {
        report(file, line, `link escapes the repository: ${target}`);
        continue;
      }
      if (!existsSync(join(root, resolved.path))) {
        report(file, line, `broken link: ${target}`);
        continue;
      }
      if (resolved.anchor && resolved.path.endsWith('.md') && read(resolved.path) !== null) {
        if (!anchors(resolved.path).has(resolved.anchor.toLowerCase())) {
          report(file, line, `broken anchor: ${target}`);
        }
      }
    }
    for (const { text, line } of lines) {
      if (text.includes(IGNORE_MARKER) || REFERENCE_DEFINITION.test(text)) continue;
      for (const token of extractPathTokens(text)) {
        if (!pathExists(token)) report(file, line, `path does not exist: ${token}`);
      }
    }
  }

  function checkBudgets({ files: entries }) {
    for (const [file, { max, bilingual }] of Object.entries(entries)) {
      checkBudget(file, max, file);
      if (!bilingual) continue;
      const twin = twinOf(file);
      checkBudget(twin, max, file);
      checkTwin(file, twin);
    }
  }

  function checkBudget(file, max, listedAs) {
    const text = read(file);
    if (text === null) {
      report(
        file === listedAs ? BUDGETS_FILE : file,
        undefined,
        file === listedAs
          ? `budgeted file does not exist: ${file}`
          : `bilingual twin of ${listedAs} does not exist`,
      );
      return;
    }
    const count = lineCount(text);
    if (count > max) report(file, undefined, `${count} lines exceeds the budget of ${max}`);
  }

  function checkTwin(file, twin) {
    const english = read(file);
    const chinese = read(twin);
    if (english === null || chinese === null) return;
    const counts = (text) => {
      const { headings } = scanMarkdown(text);
      return [2, 3].map((level) => headings.filter((h) => h.level === level).length);
    };
    const [en2, en3] = counts(english);
    const [zh2, zh3] = counts(chinese);
    if (en2 !== zh2) report(twin, undefined, `${zh2} "##" headings, ${file} has ${en2}`);
    if (en3 !== zh3) report(twin, undefined, `${zh3} "###" headings, ${file} has ${en3}`);
    for (const [doc, text, other, switcher, shape] of [
      [file, english, twin, ENGLISH_SWITCHER, 'English | [繁體中文](<twin>)'],
      [twin, chinese, file, CHINESE_SWITCHER, '[English](<twin>) | 繁體中文'],
    ]) {
      const [first = '', second = ''] = text.split(/\r?\n/);
      const target = switcher.exec(first)?.[1];
      if (target === undefined || resolveLink(doc, target)?.path !== other) {
        report(doc, 1, `line 1 must be the language switcher "${shape}" linking to ${other}`);
      } else if (second !== '') {
        report(doc, 2, 'line 2 must be blank after the language switcher');
      }
    }
  }

  function checkAgentDocLanguage(file) {
    if (!isAgentDoc(file)) return;
    for (const { text, line } of scanMarkdown(read(file) ?? '').lines) {
      if (HAN.test(text)) report(file, line, 'agent docs are English only: Han characters found');
    }
  }

  function checkWiring(markdown) {
    const wired = markdown.filter((f) => isAgentDoc(f) && f !== 'AGENTS.md');
    if (wired.length === 0) return;
    const rootText = read('AGENTS.md');
    const referenced = new Set();
    if (rootText === null) report('AGENTS.md', undefined, 'root AGENTS.md does not exist');
    else {
      for (const { target } of extractLinks(scanMarkdown(rootText).lines)) {
        const resolved = resolveLink('AGENTS.md', target);
        if (resolved) referenced.add(resolved.path);
      }
    }
    for (const file of wired) {
      if (rootText !== null && !referenced.has(file)) {
        report('AGENTS.md', undefined, `does not link to ${file}`);
      }
    }
  }

  function checkOwnerDocs({ owners: entries }) {
    for (const doc of new Set(entries.flatMap((entry) => entry.docs))) {
      if (!existsSync(join(root, doc)))
        report(OWNERS_FILE, undefined, `owner doc does not exist: ${doc}`);
    }
  }
}

function git(root, args) {
  return spawnSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

const splitNul = (output) => output.split('\0').filter(Boolean);

/** Tracked and untracked (not ignored) Markdown files that exist on disk. */
export function listMarkdownFiles(root) {
  const result = git(root, [
    'ls-files',
    '--cached',
    '--others',
    '--exclude-standard',
    '-z',
    '--',
    '*.md',
  ]);
  if (result.status !== 0) throw new Error(`git ls-files failed: ${result.stderr.trim()}`);
  return splitNul(result.stdout).filter((file) => existsSync(join(root, file)));
}

/** True when git ignores the path. */
export function isGitIgnored(root, rel) {
  return git(root, ['check-ignore', '-q', '--', rel]).status === 0;
}

/** Staged added, copied, modified, renamed and deleted paths. */
export function stagedPaths(root) {
  const result = git(root, ['diff', '--cached', '--name-only', '--diff-filter=ACMRD', '-z']);
  if (result.status !== 0) throw new Error(`git diff failed: ${result.stderr.trim()}`);
  return splitNul(result.stdout);
}

/** Parses `--root <dir>` and flag arguments. */
export function parseArgs(argv, defaultRoot) {
  const options = { root: defaultRoot, ownersStaged: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--root') options.root = resolve(argv[++i] ?? '');
    else if (argv[i] === '--owners-staged') options.ownersStaged = true;
    else throw new Error(`Unknown argument: ${argv[i]}`);
  }
  return options;
}

export function formatProblem({ file, line, message }) {
  return `${file}${line ? `:${line}` : ''}: ${message}`;
}

function main() {
  const defaultRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const { root, ownersStaged } = parseArgs(process.argv.slice(2), defaultRoot);

  if (ownersStaged) {
    try {
      const problems = [];
      const owners = loadOwners(root, problems);
      if (owners) {
        for (const group of ownerWarnings({ owners, staged: stagedPaths(root) })) {
          process.stderr.write(`${formatOwnerWarning(group)}\n`);
        }
      }
      for (const problem of problems) process.stderr.write(`warning: ${formatProblem(problem)}\n`);
    } catch (error) {
      process.stderr.write(`warning: owner-doc check failed to run: ${error.message}\n`);
    }
    return 0;
  }

  const files = listMarkdownFiles(root);
  const problems = checkDocs({ root, files, isIgnored: (rel) => isGitIgnored(root, rel) });
  for (const problem of problems) process.stdout.write(`${formatProblem(problem)}\n`);
  if (problems.length > 0) {
    process.stderr.write(`docs:check failed: ${problems.length} problem(s).\n`);
    return 1;
  }
  process.stdout.write(`docs:check ok: ${files.length} Markdown files.\n`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = main();
}
