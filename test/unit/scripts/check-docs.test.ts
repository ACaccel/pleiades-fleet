import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

interface Problem {
  file: string;
  line?: number;
  message: string;
}
interface Owners {
  owners: { paths: string[]; docs: string[] }[];
}
interface CheckDocs {
  checkDocs(options: {
    root: string;
    files: string[];
    budgets?: unknown;
    owners?: Owners;
    isIgnored?: (rel: string) => boolean;
  }): Problem[];
  slugify(heading: string): string;
  globToRegExp(glob: string): RegExp;
  matchOwners(owners: Owners, path: string): Owners['owners'];
  ownerWarnings(options: {
    owners: Owners;
    staged: string[];
  }): { paths: string[]; docs: string[] }[];
  extractPathTokens(line: string): string[];
  lineCount(text: string): number;
  twinOf(file: string): string;
  parseArgs(argv: string[], root: string): { root: string; ownersStaged: boolean };
  formatProblem(problem: Problem): string;
}

let mod: CheckDocs;

beforeAll(async () => {
  mod = (await import(
    pathToFileURL(resolve('scripts/check-docs.mjs')).href
  )) as unknown as CheckDocs;
});

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'pleiades-docs-check-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function write(files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), content);
  }
}

/** Writes the fixture and checks every Markdown file in it. */
function check(
  files: Record<string, string>,
  extra: { budgets?: unknown; owners?: Owners; isIgnored?: (rel: string) => boolean } = {},
): string[] {
  write(files);
  const markdown = Object.keys(files).filter((f) => f.endsWith('.md'));
  return mod
    .checkDocs({ root, files: markdown, budgets: { files: {} }, owners: { owners: [] }, ...extra })
    .map((p) => `${p.file}${p.line ? `:${p.line}` : ''} ${p.message}`);
}

const lines = (count: number): string => Array.from({ length: count }, () => 'x').join('\n') + '\n';

describe('links and anchors', () => {
  it('accepts valid relative links, directories and URLs', () => {
    expect(
      check({
        'a.md': '[b](docs/b.md) [d](docs/) [u](https://example.com/x.md) [m](mailto:a@b.c)\n',
        'docs/b.md': '# B\n',
      }),
    ).toEqual([]);
  });

  it('reports a broken relative link, including images and reference definitions', () => {
    const problems = check({
      'a.md': '[x](missing.md)\n![i](img.png)\n\n[ref]: gone.md\n',
    });
    expect(problems).toEqual([
      'a.md:1 broken link: missing.md',
      'a.md:2 broken link: img.png',
      'a.md:4 broken link: gone.md',
    ]);
  });

  it('reports a broken anchor in the same and another file', () => {
    const problems = check({
      'a.md': '# Title\n[ok](#title) [bad](#nope) [other](b.md#absent) [fine](b.md#sec-one)\n',
      'b.md': '## Sec One\n',
    });
    expect(problems).toEqual(['a.md:2 broken anchor: #nope', 'a.md:2 broken anchor: b.md#absent']);
  });

  it('resolves CJK heading anchors and strips punctuation like GitHub', () => {
    expect(mod.slugify('設定：伺服器 `config`')).toBe('設定伺服器-config');
    expect(
      check({
        'docs/zh-TW/a.md':
          '## 設定：伺服器\n[x](#設定伺服器) [y](#%E8%A8%AD%E5%AE%9A%E4%BC%BA%E6%9C%8D%E5%99%A8)\n',
      }),
    ).toEqual([]);
  });

  it('suffixes duplicate heading slugs', () => {
    const doc =
      '## Usage\n## Usage\n## Usage\n[a](#usage) [b](#usage-1) [c](#usage-2) [d](#usage-3)\n';
    expect(check({ 'a.md': doc })).toEqual(['a.md:4 broken anchor: #usage-3']);
  });

  it('ignores links in fenced code and inline code spans', () => {
    const doc = ['```md', '[x](nowhere.md)', '```', '`[y](nowhere.md)` text', ''].join('\n');
    expect(check({ 'a.md': doc })).toEqual([]);
  });

  it('flags a link that leaves the repository', () => {
    expect(check({ 'a.md': '[x](../outside.md)\n' })).toEqual([
      'a.md:1 link escapes the repository: ../outside.md',
    ]);
  });
});

describe('repository path tokens', () => {
  it('reports a missing src/ path in prose, inline code and fences', () => {
    const doc = [
      'See src/gone.ts here',
      'and `test/gone.test.ts`.',
      '```',
      'cd tools/gone',
      '```',
      '',
    ].join('\n');
    expect(check({ 'a.md': doc })).toEqual([
      'a.md:1 path does not exist: src/gone.ts',
      'a.md:2 path does not exist: test/gone.test.ts',
      'a.md:4 path does not exist: tools/gone',
    ]);
  });

  it('checks docs/ path tokens too', () => {
    expect(
      check({
        'a.md': '`docs/gone.md` and docs/real.md, but not `bin/x` or `<prefix>/docs/y`.\n',
        'docs/real.md': '',
      }),
    ).toEqual(['a.md:1 path does not exist: docs/gone.md']);
  });

  it('accepts existing paths, extension-less module names and gitignored paths', () => {
    expect(
      check(
        {
          'a.md': '`src/real.ts` `src/bot/index` `scripts/` `src/bot/tomori/config.json:12`\n',
          'src/real.ts': '',
          'src/bot/index.ts': '',
          'scripts/x.sh': '',
        },
        { isIgnored: (rel) => rel === 'src/bot/tomori/config.json' },
      ),
    ).toEqual([]);
  });

  it('checks the truncated prefix at a placeholder or wildcard', () => {
    expect(mod.extractPathTokens('`src/bot/<bot>/config.json` and src/**/x.ts')).toEqual([
      'src/bot/',
      'src/',
    ]);
    expect(check({ 'a.md': '`src/nope/<name>/x.json`\n', 'src/bot/.keep': '' })).toEqual([
      'a.md:1 path does not exist: src/nope/',
    ]);
  });

  it('exempts lines with the ignore-path marker', () => {
    expect(check({ 'a.md': 'Removed `src/old.ts`. <!-- docs-check: ignore-path -->\n' })).toEqual(
      [],
    );
  });

  it('does not treat URLs, relative paths or longer words as repo paths', () => {
    expect(
      mod.extractPathTokens(
        'https://example.com/src/a.ts ../src/b.ts ./test/c.ts mysrc/d.ts [l](src/e.ts) (src/f.ts) "tools/g"',
      ),
    ).toEqual(['src/f.ts', 'tools/g']);
  });

  it('strips trailing punctuation', () => {
    expect(mod.extractPathTokens('Edit src/a.ts. Then src/b.ts, or src/c.ts:3.')).toEqual([
      'src/a.ts',
      'src/b.ts',
      'src/c.ts',
    ]);
  });
});

describe('budgets and twins', () => {
  const budgets = (files: Record<string, unknown>) => ({ budgets: { files } });

  it('fails when a listed file exceeds its max or is missing', () => {
    expect(
      check({ 'a.md': lines(4) }, budgets({ 'a.md': { max: 3 }, 'gone.md': { max: 3 } })),
    ).toEqual([
      'a.md 4 lines exceeds the budget of 3',
      'docs/budgets.json budgeted file does not exist: gone.md',
    ]);
    expect(check({ 'b.md': lines(3) }, budgets({ 'b.md': { max: 3 } }))).toEqual([]);
  });

  const pair = (en: string, zh: string) => ({
    'docs/a.md': `English | [繁體中文](zh-TW/a.md)\n\n${en}`,
    'docs/zh-TW/a.md': `[English](../a.md) | 繁體中文\n\n${zh}`,
  });
  const twinBudget = budgets({ 'docs/a.md': { max: 10, bilingual: true } });

  it('accepts a matching twin', () => {
    expect(check(pair('## A\n### B\n', '## 甲\n### 乙\n'), twinBudget)).toEqual([]);
  });

  it('reports a missing twin', () => {
    expect(check({ 'docs/a.md': 'English | [繁體中文](zh-TW/a.md)\n' }, twinBudget)).toEqual([
      'docs/a.md:1 broken link: zh-TW/a.md',
      'docs/zh-TW/a.md bilingual twin of docs/a.md does not exist',
    ]);
  });

  it('holds the twin to the same max', () => {
    const files = pair('## A\n', '## 甲\n');
    files['docs/zh-TW/a.md'] += lines(12);
    expect(check(files, twinBudget)).toEqual(['docs/zh-TW/a.md 15 lines exceeds the budget of 10']);
  });

  it('reports mismatched heading counts, ignoring headings in code fences', () => {
    const problems = check(
      pair('## A\n### B\n```\n## fenced\n```\n', '## 甲\n## 乙\n'),
      twinBudget,
    );
    expect(problems).toEqual([
      'docs/zh-TW/a.md 2 "##" headings, docs/a.md has 1',
      'docs/zh-TW/a.md 0 "###" headings, docs/a.md has 1',
    ]);
  });

  it('requires the exact language switcher on line 1 of both files', () => {
    const files = {
      'docs/a.md': '# Title\n## A\n',
      'docs/zh-TW/a.md': '[English](../other.md) | 繁體中文\n\n## 甲\n',
      'docs/other.md': '',
    };
    expect(check(files, twinBudget).sort()).toEqual([
      'docs/a.md:1 line 1 must be the language switcher "English | [繁體中文](<twin>)" linking to docs/zh-TW/a.md',
      'docs/zh-TW/a.md:1 line 1 must be the language switcher "[English](<twin>) | 繁體中文" linking to docs/a.md',
    ]);
  });

  it('rejects a switcher with other wording or order', () => {
    const files = {
      'docs/a.md': '[中文](zh-TW/a.md)\n\n## A\n',
      'docs/zh-TW/a.md': '繁體中文 | [English](../a.md)\n\n## 甲\n',
    };
    expect(check(files, twinBudget).sort()).toEqual([
      'docs/a.md:1 line 1 must be the language switcher "English | [繁體中文](<twin>)" linking to docs/zh-TW/a.md',
      'docs/zh-TW/a.md:1 line 1 must be the language switcher "[English](<twin>) | 繁體中文" linking to docs/a.md',
    ]);
  });

  it('requires a blank line 2 after the switcher', () => {
    const files = {
      'docs/a.md': 'English | [繁體中文](zh-TW/a.md)\n## A\n',
      'docs/zh-TW/a.md': '[English](../a.md) | 繁體中文\n\n## 甲\n',
    };
    expect(check(files, twinBudget)).toEqual([
      'docs/a.md:2 line 2 must be blank after the language switcher',
    ]);
  });

  it('does not accept a switch to a same-named file elsewhere', () => {
    const files = {
      ...pair('## A\n', '## 甲\n'),
      'docs/zh-TW/a.md': '[English](../../b/a.md) | 繁體中文\n\n## 甲\n',
      'b/a.md': '',
    };
    expect(check(files, twinBudget)).toEqual([
      'docs/zh-TW/a.md:1 line 1 must be the language switcher "[English](<twin>) | 繁體中文" linking to docs/a.md',
    ]);
  });

  it('keeps the root README twin beside it', () => {
    const files = {
      'README.md': 'English | [繁體中文](README.zh-TW.md)\n\n## A\n',
      'README.zh-TW.md': '[English](README.md) | 繁體中文\n\n## 甲\n',
    };
    expect(check(files, budgets({ 'README.md': { max: 10, bilingual: true } }))).toEqual([]);
  });
});

describe('agent doc wiring and language', () => {
  const rootDoc = '# Root\n[h](src/h/AGENTS.md) [p](docs/agents/one.md)\n';

  it('accepts a linked nested AGENTS.md and a linked agent doc', () => {
    expect(
      check({
        'AGENTS.md': rootDoc,
        'src/h/AGENTS.md': '# H\n',
        'docs/agents/one.md': '# One\n',
      }),
    ).toEqual([]);
  });

  it('reports unreferenced nested AGENTS.md and agent docs', () => {
    expect(
      check({
        'AGENTS.md': '# Root\n',
        'src/h/AGENTS.md': '# H\n',
        'docs/agents/one.md': '# One\n',
      }),
    ).toEqual([
      'AGENTS.md does not link to docs/agents/one.md',
      'AGENTS.md does not link to src/h/AGENTS.md',
    ]);
  });

  it('does not index files below docs/agents subdirectories or other docs', () => {
    expect(
      check({ 'AGENTS.md': '# Root\n', 'docs/agents/x/two.md': '# Two\n', 'docs/g.md': '# G\n' }),
    ).toEqual([]);
  });

  it('rejects Han characters in agent docs, including code, and allows them elsewhere', () => {
    expect(
      check({
        'AGENTS.md': '# Root\n[h](src/h/AGENTS.md) [p](docs/agents/one.md)\nUse 設定.\n',
        'src/h/AGENTS.md': '# H\n```\n中文\n```\n',
        'docs/agents/one.md': '# One\n',
        'docs/zh-TW/g.md': '# 指南\n',
      }),
    ).toEqual([
      'AGENTS.md:3 agent docs are English only: Han characters found',
      'src/h/AGENTS.md:3 agent docs are English only: Han characters found',
    ]);
  });
});

describe('doc owners', () => {
  const owners: Owners = {
    owners: [
      { paths: ['src/handlers/**'], docs: ['src/handlers/AGENTS.md', 'README.md'] },
      { paths: ['src/plugins/**'], docs: ['src/plugins/AGENTS.md'] },
      { paths: ['src/plugins/message-backup/**', 'src/**/config.ts'], docs: ['docs/m.md'] },
    ],
  };

  it('reports owner docs that do not exist', () => {
    expect(check({ 'README.md': '# R\n' }, { owners })).toEqual([
      'scripts/doc-owners.json owner doc does not exist: src/handlers/AGENTS.md',
      'scripts/doc-owners.json owner doc does not exist: src/plugins/AGENTS.md',
      'scripts/doc-owners.json owner doc does not exist: docs/m.md',
    ]);
  });

  it('reports malformed owner and budget files', () => {
    write({ 'scripts/doc-owners.json': '{"owners": 1}', 'docs/budgets.json': '{' });
    const problems = mod.checkDocs({ root, files: [] });
    expect(problems.map((p) => p.message)).toEqual([
      expect.stringContaining('invalid JSON'),
      expect.stringContaining('expected { "owners"'),
    ]);
  });

  it('matches globs with ** and *', () => {
    const re = (glob: string, path: string) => mod.globToRegExp(glob).test(path);
    expect(re('src/handlers/**', 'src/handlers/a/b.ts')).toBe(true);
    expect(re('src/handlers/**', 'src/plugins/a.ts')).toBe(false);
    expect(re('src/**/config.ts', 'src/config.ts')).toBe(true);
    expect(re('src/**/config.ts', 'src/a/b/config.ts')).toBe(true);
    expect(re('src/bot/*/config.example.json', 'src/bot/x/config.example.json')).toBe(true);
    expect(re('src/bot/*/config.example.json', 'src/bot/x/y/config.example.json')).toBe(false);
    expect(re('package.json', 'package.json')).toBe(true);
    expect(re('package.json', 'packageXjson')).toBe(false);
    expect(re('a?c', 'abc')).toBe(true);
  });

  it('matches every entry whose glob matches', () => {
    expect(mod.matchOwners(owners, 'src/plugins/message-backup/x.ts')).toHaveLength(2);
    expect(mod.matchOwners(owners, 'docs/x.ts')).toHaveLength(0);
  });

  it('warns for staged code without an owner doc and groups by doc set', () => {
    expect(
      mod.ownerWarnings({
        owners,
        staged: ['src/handlers/a.ts', 'src/handlers/b.ts', 'src/plugins/x.ts', 'test/t.ts'],
      }),
    ).toEqual([
      {
        paths: ['src/handlers/a.ts', 'src/handlers/b.ts'],
        docs: ['README.md', 'src/handlers/AGENTS.md'],
      },
      { paths: ['src/plugins/x.ts'], docs: ['src/plugins/AGENTS.md'] },
    ]);
  });

  it('does not warn when any matching owner doc is staged', () => {
    expect(mod.ownerWarnings({ owners, staged: ['src/handlers/a.ts', 'README.md'] })).toEqual([]);
    expect(
      mod.ownerWarnings({ owners, staged: ['src/plugins/message-backup/a.ts', 'docs/m.md'] }),
    ).toEqual([]);
  });

  it('never warns about doc files themselves', () => {
    expect(mod.ownerWarnings({ owners, staged: ['src/handlers/AGENTS.md', 'docs/x.md'] })).toEqual(
      [],
    );
  });
});

describe('helpers', () => {
  it('counts lines like wc -l', () => {
    expect([
      mod.lineCount(''),
      mod.lineCount('a'),
      mod.lineCount('a\n'),
      mod.lineCount('a\nb\n'),
    ]).toEqual([0, 1, 1, 2]);
  });

  it('derives twin names and formats problems', () => {
    expect(mod.twinOf('README.md')).toBe('README.zh-TW.md');
    expect(mod.twinOf('docs/guides/x.md')).toBe('docs/zh-TW/guides/x.md');
    expect(mod.twinOf('docs/configuration.md')).toBe('docs/zh-TW/configuration.md');
    expect(mod.twinOf('CONTRIBUTING.md')).toBe('docs/zh-TW/CONTRIBUTING.md');
    expect(mod.twinOf('SECURITY.md')).toBe('docs/zh-TW/SECURITY.md');
    expect(mod.twinOf('tools/migration/README.md')).toBe('docs/zh-TW/tools/migration/README.md');
    expect(mod.formatProblem({ file: 'a.md', line: 3, message: 'm' })).toBe('a.md:3: m');
    expect(mod.formatProblem({ file: 'a.md', message: 'm' })).toBe('a.md: m');
  });

  it('parses CLI arguments', () => {
    expect(mod.parseArgs(['--root', '/tmp/x', '--owners-staged'], '/d')).toEqual({
      root: '/tmp/x',
      ownersStaged: true,
    });
    expect(() => mod.parseArgs(['--bogus'], '/d')).toThrow('Unknown argument');
  });
});
