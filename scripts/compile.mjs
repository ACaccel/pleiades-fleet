/**
 * Compile `src/` to CommonJS with `tsconfig.build.json`, the code a release
 * runs. Type errors fail the build. Path aliases (`@core/*`, `@bot`, ...) are
 * rewritten to relative `require` paths during emit, so the output needs no
 * runtime resolver, and the locale catalogs are copied beside the code.
 *
 *   node scripts/compile.mjs <outDir>   compile into <outDir> (replaced)
 *   node scripts/compile.mjs --check    compile into a temporary directory,
 *                                       verify every relative require, remove it
 */
import { cp, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** Directories under `src/` read from disk at runtime rather than imported. */
const RUNTIME_ASSETS = ['i18n/locales'];

function loadTypeScript() {
  try {
    return createRequire(join(root, 'package.json'))('typescript');
  } catch (cause) {
    throw new Error('TypeScript is not installed; run npm ci first.', { cause });
  }
}

/** The tsconfig `paths` table as `[prefix, wildcard, absolute target]` entries. */
function aliasTable(options, projectRoot) {
  return Object.entries(options.paths ?? {}).map(([pattern, targets]) => {
    if (targets.length !== 1) throw new Error(`Alias ${pattern} must have exactly one target.`);
    const wildcard = pattern.endsWith('/*');
    const target = resolve(options.pathsBasePath ?? projectRoot, targets[0]);
    return [
      wildcard ? pattern.slice(0, -1) : pattern,
      wildcard,
      wildcard ? target.slice(0, -1) : target,
    ];
  });
}

function aliasTarget(aliases, specifier) {
  for (const [prefix, wildcard, target] of aliases) {
    if (wildcard ? specifier.startsWith(prefix) : specifier === prefix) {
      return wildcard ? target + specifier.slice(prefix.length) : target;
    }
  }
  return undefined;
}

/** After the CommonJS transform: `require("@core/x")` becomes `require("../core/x")`. */
function rewriteAliases(ts, aliases) {
  return (context) => (sourceFile) => {
    const visit = (node) => {
      if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === 'require' &&
        node.arguments.length === 1 &&
        ts.isStringLiteral(node.arguments[0])
      ) {
        const target = aliasTarget(aliases, node.arguments[0].text);
        if (target !== undefined) {
          let specifier = relative(dirname(sourceFile.fileName), target).split(sep).join('/');
          if (!specifier.startsWith('.')) specifier = `./${specifier}`;
          return context.factory.updateCallExpression(node, node.expression, node.typeArguments, [
            context.factory.createStringLiteral(specifier),
          ]);
        }
      }
      return ts.visitEachChild(node, visit, context);
    };
    return ts.visitNode(sourceFile, visit);
  };
}

/**
 * Compile `<projectRoot>/tsconfig.build.json` into `outDir` (absolute) and copy
 * the runtime assets; throws with the formatted diagnostics on any error,
 * before anything is written.
 */
export async function compile(outDir, { projectRoot = root, assets = RUNTIME_ASSETS } = {}) {
  if (!isAbsolute(outDir)) throw new Error(`Output directory must be absolute: ${outDir}`);
  const ts = loadTypeScript();
  const host = formatHost(ts, projectRoot);
  const configFile = join(projectRoot, 'tsconfig.build.json');
  const read = ts.readConfigFile(configFile, ts.sys.readFile);
  if (read.error) throw new Error(ts.formatDiagnostics([read.error], host));
  const parsed = ts.parseJsonConfigFileContent(
    read.config,
    ts.sys,
    projectRoot,
    { outDir },
    configFile,
  );
  if (parsed.errors.length > 0) throw new Error(ts.formatDiagnostics(parsed.errors, host));

  const program = ts.createProgram({ rootNames: parsed.fileNames, options: parsed.options });
  const diagnostics = ts.getPreEmitDiagnostics(program);
  if (diagnostics.length > 0) {
    throw new Error(ts.formatDiagnosticsWithColorAndContext(diagnostics, host));
  }
  await rm(outDir, { recursive: true, force: true });
  const emitted = program.emit(undefined, undefined, undefined, false, {
    after: [rewriteAliases(ts, aliasTable(parsed.options, projectRoot))],
  });
  if (emitted.diagnostics.length > 0) {
    throw new Error(ts.formatDiagnosticsWithColorAndContext(emitted.diagnostics, host));
  }
  for (const asset of assets) {
    await cp(join(projectRoot, 'src', asset), join(outDir, asset), {
      recursive: true,
      filter: (source) => !source.endsWith('.md'),
    });
  }
}

function formatHost(ts, projectRoot) {
  return {
    getCanonicalFileName: (name) => name,
    getCurrentDirectory: () => projectRoot,
    getNewLine: () => ts.sys.newLine,
  };
}

async function* javascriptFiles(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) yield* javascriptFiles(path);
    else if (entry.name.endsWith('.js')) yield path;
  }
}

/**
 * Fail when an emitted `require` does not resolve from where the file sits: a
 * missing module, or a path alias that survived the rewrite.
 */
export async function verifyRequires(outDir) {
  const problems = [];
  for await (const file of javascriptFiles(outDir)) {
    const resolveFrom = createRequire(file);
    const text = await readFile(file, 'utf8');
    for (const [, specifier] of text.matchAll(/\brequire\("([^"]+)"\)/g)) {
      try {
        resolveFrom.resolve(specifier);
      } catch {
        problems.push(`${relative(outDir, file)}: cannot resolve ${specifier}`);
      }
    }
  }
  if (problems.length > 0)
    throw new Error(`Compiled output is incomplete:\n${problems.join('\n')}`);
}

async function main(args) {
  if (args.length === 1 && args[0] === '--check') {
    const directory = await mkdtemp(join(root, 'node_modules', '.pleiades-build-check-'));
    try {
      await compile(join(directory, 'dist'));
      await verifyRequires(join(directory, 'dist'));
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
    process.stdout.write('build check: src compiles and every require resolves\n');
    return;
  }
  if (args.length === 1 && !args[0].startsWith('-')) {
    const outDir = resolve(args[0]);
    await compile(outDir);
    await verifyRequires(outDir);
    return;
  }
  throw new Error('Usage: node scripts/compile.mjs <outDir> | --check');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
