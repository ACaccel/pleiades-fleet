/**
 * Guards that command-registration JSON is localised to the translator's
 * locale — the behaviour `src/register.ts` relies on so a bot registered with
 * `config.language: "en"` registers English slash-command descriptions.
 *
 * The translator register builds carries the bot's `fallbackLocale`;
 * without it every bot would register `zh-TW` text regardless of its
 * configured language.
 *
 * Imports `command` / `command-builder` directly (not the `@cmd` barrel)
 * to stay out of the generated-registry import; reads the real catalog
 * via `resolveLocalesDir`, like the i18n catalog-runtime suite.
 */
import { describe, expect, it } from 'vitest';

import { resolveLocalesDir } from '../../../src/bot/locales-dir';
import { createDefaultTranslator, type Locale } from '../../../src/core/i18n';
import { buildCommandJsonBody } from '../../../src/handlers/commands/command-builder';
import { localizeCommandConfig } from '../../../src/handlers/commands/command';
import '../../../src/handlers/commands';
import { COMMAND_REGISTRY } from '../../../src/handlers/commands/registry.generated';

const descriptionFor = async (locale: Locale): Promise<string | undefined> => {
  const translator = await createDefaultTranslator({
    localesDir: resolveLocalesDir(),
    fallbackLocale: locale,
  });
  const json = buildCommandJsonBody(localizeCommandConfig({ name: 'talk' }, translator)) as {
    description?: string;
  };
  return json.description;
};

describe('register command localization honors the configured locale', () => {
  it('resolves a command description in the translator locale, differing per locale', async () => {
    const en = await descriptionFor('en');
    const zh = await descriptionFor('zh-TW');
    expect(en).toBeTruthy();
    expect(zh).toBeTruthy();
    expect(en).not.toBe(zh);
  });
});

interface JsonNode {
  readonly name?: string;
  readonly name_localizations?: unknown;
  readonly description?: string;
  readonly description_localizations?: Readonly<Record<string, string>> | null;
  readonly options?: readonly JsonNode[];
  readonly choices?: readonly {
    readonly name: string;
    readonly name_localizations?: Readonly<Record<string, string>> | null;
  }[];
}

/** Every node of a command body that carries a description: root, groups, subcommands, options. */
const describedNodes = (node: JsonNode): JsonNode[] => [
  node,
  ...(node.options ?? []).flatMap(describedNodes),
];

describe('per-client description localizations', () => {
  it.each(['en', 'zh-TW'] as const)(
    'registers en-US, en-GB and zh-TW text for every command of a %s bot, with English names',
    async (locale) => {
      const translator = await createDefaultTranslator({
        localesDir: resolveLocalesDir(),
        fallbackLocale: locale,
      });
      const zh = await createDefaultTranslator({
        localesDir: resolveLocalesDir(),
        fallbackLocale: 'zh-TW',
      });
      let localizedChoices = 0;
      for (const [id, Handler] of Object.entries(COMMAND_REGISTRY)) {
        const command = new Handler();
        if (command.config.type !== undefined) continue;
        const body = buildCommandJsonBody(
          localizeCommandConfig(command.config, translator),
        ) as JsonNode;
        expect(body.name, id).toBe(id);
        expect(body.description_localizations?.['zh-TW'], id).toBe(
          zh.t(`commands:${id}.description`),
        );
        for (const node of describedNodes(body)) {
          expect(node.name_localizations ?? null, `${id} ${node.name}`).toBeNull();
          expect(Object.keys(node.description_localizations ?? {}).sort(), node.name).toEqual([
            'en-GB',
            'en-US',
            'zh-TW',
          ]);
          expect(node.description_localizations?.['en-US']).toBe(
            node.description_localizations?.['en-GB'],
          );
          // Catalog labels are localized; labels a handler supplies itself
          // (provider brand names, personas) are the same in every client.
          for (const choice of node.choices ?? []) {
            if (choice.name_localizations) localizedChoices += 1;
            expect([0, 3], choice.name).toContain(
              Object.keys(choice.name_localizations ?? {}).length,
            );
          }
        }
      }
      expect(localizedChoices).toBeGreaterThan(0);
    },
  );

  it('keeps a chat-input description in the bot language while localizing it per client', async () => {
    const translator = await createDefaultTranslator({
      localesDir: resolveLocalesDir(),
      fallbackLocale: 'zh-TW',
    });
    const body = buildCommandJsonBody(
      localizeCommandConfig({ name: 'talk' }, translator),
    ) as JsonNode;
    expect(body.description).toBe(translator.t('commands:talk.description', undefined, 'zh-TW'));
    expect(body.description_localizations).toEqual({
      'en-US': translator.t('commands:talk.description', undefined, 'en'),
      'en-GB': translator.t('commands:talk.description', undefined, 'en'),
      'zh-TW': translator.t('commands:talk.description', undefined, 'zh-TW'),
    });
  });
});
