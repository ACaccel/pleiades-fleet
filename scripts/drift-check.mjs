/**
 * Report-only documentation drift check (`npm run docs:drift`).
 *
 * Runs the docs:check gate, then reports what the gate cannot enforce:
 * budget headroom, owner docs older than the code they own, and upgrade
 * notes that should have been dropped at the latest release. It exits 1
 * only when docs:check itself reports problems.
 *
 * CLI: `node scripts/drift-check.mjs [--root <dir>]`
 * Needs full git history (`fetch-depth: 0` with tags); a shallow clone or a
 * missing tag degrades to a note.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  checkDocs,
  formatProblem,
  isGitIgnored,
  lineCount,
  listMarkdownFiles,
  loadBudgets,
  loadOwners,
  parseArgs,
  scanMarkdown,
  twinOf,
} from './check-docs.mjs';

const UPGRADING = 'docs/upgrading.md';
const SHOWN_COMMITS = 5;

const out = (text = '') => process.stdout.write(`${text}\n`);

function git(root, args) {
  return spawnSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

function lineTotal(root, rel) {
  const full = join(root, rel);
  return existsSync(full) ? lineCount(readFileSync(full, 'utf8')) : null;
}

function reportBudgets(root, budgets) {
  out('## Budget headroom (lines / max)');
  for (const [file, { max, bilingual }] of Object.entries(budgets.files)) {
    const names = bilingual ? [file, twinOf(file)] : [file];
    const cells = names.map((name) => `${name} ${lineTotal(root, name) ?? 'missing'}/${max}`);
    out(`  ${cells.join('  |  ')}`);
  }
}

function reportOwnerDrift(root, owners) {
  out('## Owner docs older than the code they own');
  if (git(root, ['rev-parse', '--is-shallow-repository']).stdout.trim() === 'true') {
    out('  note: shallow clone; history is truncated, results are unreliable.');
  }
  const lastCommit = new Map();
  const docCommit = (doc) => {
    if (!lastCommit.has(doc)) {
      const result = git(root, ['log', '-1', '--format=%H', '--', doc]);
      lastCommit.set(doc, result.status === 0 ? result.stdout.trim() : '');
    }
    return lastCommit.get(doc);
  };
  let stale = 0;
  for (const entry of owners.owners) {
    // Documentation commits under an owned path (nested AGENTS.md, tool READMEs)
    // are not code drift.
    const pathspecs = [...entry.paths.map((glob) => `:(glob)${glob}`), ':(exclude,glob)**/*.md'];
    for (const doc of entry.docs) {
      const since = docCommit(doc);
      if (!since) continue;
      const log = git(root, ['log', '--oneline', `${since}..HEAD`, '--', ...pathspecs]);
      const commits = log.status === 0 ? log.stdout.split('\n').filter(Boolean) : [];
      if (commits.length === 0) continue;
      stale++;
      out(
        `  ${doc}: ${commits.length} commit(s) touched ${entry.paths.join(', ')} since ${since.slice(0, 8)}`,
      );
      for (const commit of commits.slice(0, SHOWN_COMMITS)) out(`    ${commit}`);
      if (commits.length > SHOWN_COMMITS) out(`    ... ${commits.length - SHOWN_COMMITS} more`);
    }
  }
  if (stale === 0) out('  none');
}

function reportStaleUpgradeNotes(root) {
  out('## Upgrade notes that should have been dropped at the latest release');
  const tag = git(root, ['describe', '--tags', '--abbrev=0']);
  if (tag.status !== 0) {
    out('  note: no release tag reachable; skipped.');
    return;
  }
  const latest = tag.stdout.trim();
  let found = 0;
  for (const file of [UPGRADING, twinOf(UPGRADING)]) {
    if (!existsSync(join(root, file))) continue;
    const { headings } = scanMarkdown(readFileSync(join(root, file), 'utf8'));
    for (const heading of headings.filter((h) => h.level === 2)) {
      const blame = git(root, [
        'blame',
        '--porcelain',
        '-L',
        `${heading.line},${heading.line}`,
        '--',
        file,
      ]);
      const commit = /^([0-9a-f]{40}) /.exec(blame.stdout ?? '')?.[1];
      if (blame.status !== 0 || !commit || /^0+$/.test(commit)) continue;
      const ancestor = git(root, ['merge-base', '--is-ancestor', commit, latest]);
      if (ancestor.status === 0) {
        found++;
        out(
          `  ${file}:${heading.line}: "${heading.text}" was added in ${commit.slice(0, 8)}, shipped in ${latest}`,
        );
      } else if (ancestor.status !== 1) {
        out(`  note: cannot compare ${commit.slice(0, 8)} with ${latest}; history may be shallow.`);
        return;
      }
    }
  }
  if (found === 0) out('  none');
}

function main() {
  const defaultRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const { root } = parseArgs(process.argv.slice(2), defaultRoot);

  const problems = checkDocs({
    root,
    files: listMarkdownFiles(root),
    isIgnored: (rel) => isGitIgnored(root, rel),
  });
  out(`## docs:check: ${problems.length} problem(s)`);
  for (const problem of problems) out(`  ${formatProblem(problem)}`);

  const config = [];
  const budgets = loadBudgets(root, config);
  const owners = loadOwners(root, config);
  if (budgets) reportBudgets(root, budgets);
  if (owners) reportOwnerDrift(root, owners);
  reportStaleUpgradeNotes(root);
  return problems.length > 0 ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = main();
}
