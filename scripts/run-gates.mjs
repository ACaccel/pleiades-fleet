/**
 * The quality gates, shared by `npm run verify` and the pre-push hook.
 *
 * The independent static gates run in parallel with their output buffered and
 * printed per gate once it finishes; then `test:coverage` runs alone with its
 * output streamed, because it already uses every core. Any failure fails the
 * run, and a failed static gate skips the tests.
 *
 * Each gate is `npm run <gate>` with the caller's environment and directory.
 * The coverage run also records per-project test counts
 * (`scripts/vitest-project-counts.ts`) and fails when a Vitest project
 * collected no tests: Vitest itself passes a project whose glob matches
 * nothing. CI applies the same check to its own coverage run.
 */
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Gates that only read the tree; safe to run side by side. */
export const PARALLEL_GATES = [
  'typecheck',
  'build:check',
  'lint',
  'format:check',
  'docs:check',
  'handlers:gen:check',
  'config:docs:check',
  'knip',
  'knip:prod',
  'security',
];

/** Gates that run alone, after the parallel ones pass. */
export const SERIAL_GATES = ['test:coverage'];

/** The gate whose run must collect tests in every {@link VITEST_PROJECTS} entry. */
const COVERAGE_GATE = 'test:coverage';

/** Every Vitest project in `vitest.projects.ts`; each must contain tests. */
export const VITEST_PROJECTS = [
  'unit',
  'integration',
  'integration-nodb',
  'contract',
  'i18n',
  'tools',
];

/** Extra `npm run test:coverage --` arguments that write the counts to `file`. */
export const projectCountArguments = (file) => [
  '--reporter=default',
  '--reporter=./scripts/vitest-project-counts.ts',
  `--outputFile.project-counts=${file}`,
];

/** The projects of {@link VITEST_PROJECTS} with no collected test in `counts`. */
export const emptyProjects = (counts, projects = VITEST_PROJECTS) =>
  projects.filter((project) => !((counts[project] ?? 0) > 0));

const seconds = (started) => `${((Date.now() - started) / 1000).toFixed(1)} s`;

function runBuffered(gate) {
  return new Promise((resolveGate) => {
    const started = Date.now();
    const chunks = [];
    const child = spawn('npm', ['run', gate], { stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', (chunk) => chunks.push(chunk));
    child.stderr.on('data', (chunk) => chunks.push(chunk));
    child.once('error', (error) => {
      chunks.push(Buffer.from(`${error.message}\n`));
    });
    child.once('close', (code, signal) => {
      const ok = code === 0;
      process.stdout.write(
        `${ok ? 'ok  ' : 'FAIL'} ${gate} (${ok ? seconds(started) : (signal ?? `exit ${code}`)})\n`,
      );
      if (!ok) process.stdout.write(`${Buffer.concat(chunks).toString()}\n`);
      resolveGate(ok);
    });
  });
}

function runStreamed(gate, extraArguments = []) {
  return new Promise((resolveGate) => {
    process.stdout.write(`Running ${gate}...\n`);
    const args = extraArguments.length > 0 ? ['--', ...extraArguments] : [];
    const child = spawn('npm', ['run', gate, ...args], { stdio: 'inherit' });
    child.once('error', (error) => {
      process.stderr.write(`${error.message}\n`);
      resolveGate(false);
    });
    child.once('close', (code) => resolveGate(code === 0));
  });
}

/** Run the coverage gate, then require tests in every Vitest project. */
async function runCoverage(gate) {
  const directory = await mkdtemp(join(tmpdir(), 'pleiades-gates-'));
  try {
    const countsFile = join(directory, 'project-counts.json');
    if (!(await runStreamed(gate, projectCountArguments(countsFile)))) return false;
    let counts;
    try {
      counts = JSON.parse(await readFile(countsFile, 'utf8'));
    } catch (error) {
      process.stderr.write(`Vitest project counts are unreadable: ${error.message}\n`);
      return false;
    }
    const empty = emptyProjects(counts);
    if (empty.length > 0) {
      process.stderr.write(`Empty Vitest projects: ${empty.join(', ')}\n`);
      return false;
    }
    process.stdout.write(`All ${VITEST_PROJECTS.length} Vitest projects contain tests.\n`);
    return true;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/** Run every gate; resolves to the names of the gates that failed. */
export async function runGates({ parallel = PARALLEL_GATES, serial = SERIAL_GATES } = {}) {
  process.stdout.write(`Running ${parallel.join(', ')} in parallel...\n`);
  const results = await Promise.all(parallel.map((gate) => runBuffered(gate)));
  const failed = parallel.filter((_gate, index) => !results[index]);
  if (failed.length > 0) {
    process.stdout.write(`Skipping ${serial.join(', ')} after a failed gate.\n`);
    return failed;
  }
  for (const gate of serial) {
    const ok = gate === COVERAGE_GATE ? await runCoverage(gate) : await runStreamed(gate);
    if (!ok) failed.push(gate);
  }
  return failed;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runGates().then(
    (failed) => {
      if (failed.length > 0) {
        process.stderr.write(`Gates failed: ${failed.join(', ')}\n`);
        process.exitCode = 1;
      } else {
        process.stdout.write('All gates passed.\n');
      }
    },
    (error) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 1;
    },
  );
}
