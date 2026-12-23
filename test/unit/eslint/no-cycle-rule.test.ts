import { describe, expect, it } from 'vitest';
import { ESLint } from 'eslint';
import path from 'node:path';

/**
 * `import-x/no-cycle` only follows imports into modules whose extension and
 * parser it knows. Without the TypeScript settings it silently inspected no
 * `.ts` file, so these cases pin the resolved config rather than the rule's
 * findings (a real cycle would fail `npm run lint` itself).
 */
const PROJECT_ROOT = path.resolve(__dirname, '../../..');

const configFor = async (file: string) => {
  const eslint = new ESLint({
    cwd: PROJECT_ROOT,
    overrideConfigFile: path.join(PROJECT_ROOT, 'eslint.config.mjs'),
  });
  const config = await eslint.calculateConfigForFile(path.join(PROJECT_ROOT, file));
  if (config === undefined) throw new Error(`No ESLint config for ${file}`);
  return config as {
    rules?: Record<string, unknown>;
    settings?: Record<string, unknown>;
  };
};

describe('import cycle detection', () => {
  it('follows TypeScript modules', async () => {
    const { settings } = await configFor('src/core/result/result.ts');

    expect(settings?.['import-x/extensions']).toEqual(expect.arrayContaining(['.ts']));
    expect(settings?.['import-x/parsers']).toEqual({
      '@typescript-eslint/parser': expect.arrayContaining(['.ts']),
    });
  });

  it.each([
    'src/core/result/result.ts',
    'src/application/guild-settings/service.ts',
    'src/handlers/commands/role/shared/temp-list-view.ts',
    'src/handlers/commands/grouped-command.ts',
    'src/plugins/temp-role/plugin.ts',
    'test/unit/eslint/no-cycle-rule.test.ts',
  ])('is an error in %s', async (file) => {
    const { rules } = await configFor(file);

    expect(rules?.['import-x/no-cycle']).toEqual([2]);
  });

  it.each([
    'src/handlers/commands/index.ts',
    'src/handlers/commands/talk/index.ts',
    'src/handlers/buttons/index.ts',
    'src/handlers/buttons/giveaway/index.ts',
    'src/handlers/modals/index.ts',
    'src/handlers/select-menus/help_category/index.ts',
  ])('is off only for the registry-barrel pattern in %s', async (file) => {
    const { rules } = await configFor(file);

    expect(rules?.['import-x/no-cycle']).toEqual([0]);
  });
});
