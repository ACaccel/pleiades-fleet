import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

interface CompileModule {
  compile(
    outDir: string,
    options?: { projectRoot?: string; assets?: readonly string[] },
  ): Promise<void>;
  verifyRequires(outDir: string): Promise<void>;
}

let mod: CompileModule;
let project: string;

const write = (relative: string, text: string): void => {
  const file = join(project, relative);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
};

beforeAll(async () => {
  mod = (await import(pathToFileURL(resolve('scripts/compile.mjs')).href)) as CompileModule;
});

beforeEach(() => {
  project = mkdtempSync(join(tmpdir(), 'pleiades-compile-'));
  write(
    'tsconfig.build.json',
    JSON.stringify({
      compilerOptions: {
        target: 'ES2022',
        module: 'CommonJS',
        moduleResolution: 'Bundler',
        rootDir: 'src',
        strict: true,
        types: [],
        paths: { '@lib/*': ['./src/lib/*'], '@root': ['./src/lib/index'] },
      },
      include: ['src/**/*'],
    }),
  );
  write('src/lib/index.ts', "export { twice } from './math';\n");
  write('src/lib/math.ts', 'export const twice = (n: number): number => n * 2;\n');
  write(
    'src/app/main.ts',
    "import { twice } from '@lib/math';\nimport * as root from '@root';\n" +
      'export const answer = twice(20) + root.twice(1);\n',
  );
  write('src/i18n/locales/en/replies.json', '{"hello":"Hello"}\n');
  write('src/i18n/locales/README.md', '# not shipped\n');
});

afterEach(() => {
  rmSync(project, { recursive: true, force: true });
});

// Each case starts the TypeScript compiler, which takes seconds under a full parallel run.
describe('release compiler', { timeout: 20_000 }, () => {
  it('rewrites path aliases to relative requires and copies the locale catalogs', async () => {
    const out = join(project, 'out');
    await mod.compile(out, { projectRoot: project, assets: ['i18n/locales'] });
    const main = readFileSync(join(out, 'app/main.js'), 'utf8');
    expect(main).toContain('require("../lib/math")');
    expect(main).toContain('require("../lib/index")');
    expect(main).not.toContain('@lib');
    expect(createRequire(join(out, 'app/main.js'))('./main.js')).toEqual({ answer: 42 });
    expect(existsSync(join(out, 'i18n/locales/en/replies.json'))).toBe(true);
    expect(existsSync(join(out, 'i18n/locales/README.md'))).toBe(false);
    await expect(mod.verifyRequires(out)).resolves.toBeUndefined();
  });

  it('fails on a type error without writing output', async () => {
    write('src/app/broken.ts', "export const n: number = 'text';\n");
    const out = join(project, 'out');
    await expect(mod.compile(out, { projectRoot: project, assets: [] })).rejects.toThrow(/TS2322/);
    expect(existsSync(out)).toBe(false);
  });

  it('reports a require that does not resolve from the compiled file', async () => {
    write('out/app/main.js', 'require("./missing");\nrequire("@lib/math");\n');
    await expect(mod.verifyRequires(join(project, 'out'))).rejects.toThrow(
      /app\/main\.js: cannot resolve \.\/missing\n.*cannot resolve @lib\/math/,
    );
  });
});
