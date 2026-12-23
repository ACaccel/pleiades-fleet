import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const localVariables = execFileSync('git', ['rev-parse', '--local-env-vars'], { encoding: 'utf8' })
  .trim()
  .split('\n');
/** The test environment minus Git's repository variables, which a hook run would inherit. */
const cleanEnvironment = (): NodeJS.ProcessEnv => {
  const env = { ...process.env };
  for (const name of localVariables) delete env[name];
  return env;
};

describe('commit-msg hook', () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'pleiades-commit-msg-'));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  const check = (message: string) => {
    const file = join(root, 'COMMIT_EDITMSG');
    writeFileSync(file, message);
    return spawnSync('sh', [resolve('.githooks/commit-msg'), file], {
      encoding: 'utf8',
      env: cleanEnvironment(),
    });
  };
  const subject = 'feat(scheduling): accept compound durations';

  it('accepts a conventional subject with a human co-author', () => {
    const result = check(
      `${subject}\n\nWhy it matters.\n\nCo-authored-by: Jane Doe <jane@example.invalid>\n`,
    );
    expect(result.status, result.stderr).toBe(0);
  });

  it('rejects a subject without a type and scope', () => {
    const result = check('update things\n');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('<type>(<scope>): <subject>');
  });

  it.each([
    'Co-authored-by: Claude <noreply@anthropic.com>',
    'co-authored-by: Claude Opus <noreply@example.invalid>',
    'Co-Authored-By: GitHub Copilot <copilot@users.noreply.github.com>',
    'Co-authored-by: Codex <codex@openai.com>',
    'Co-authored-by: Gemini <gemini@google.invalid>',
    'Assisted-by: ChatGPT',
    'Generated with Claude Code',
    '\u{1F916} Generated with [Claude Code](https://claude.com/claude-code)',
  ])('rejects the AI attribution line %j', (line) => {
    const result = check(`${subject}\n\nWhy it matters.\n\n${line}\n`);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('must not carry AI attribution');
  });

  it('applies the attribution rule to merge commits too', () => {
    const result = check(
      "Merge branch 'feature'\n\nCo-authored-by: Claude <noreply@anthropic.com>\n",
    );
    expect(result.status).toBe(1);
  });

  it('accepts prose that mentions an AI vendor and ignores comments and the verbose diff', () => {
    const result = check(
      [
        'feat(llm): add Gemini and OpenAI providers',
        '',
        'The commit-msg hook rejects Co-authored-by: Claude trailers.',
        '# Co-authored-by: Claude <noreply@anthropic.com>',
        '# ------------------------ >8 ------------------------',
        '+Co-authored-by: Claude <noreply@anthropic.com>',
        '',
      ].join('\n'),
    );
    expect(result.status, result.stderr).toBe(0);
  });
});
