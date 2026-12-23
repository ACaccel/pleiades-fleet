# Locale catalogs

One folder per supported locale (`en`, `zh-TW`). Each folder holds the same JSON files, one
per namespace. `test/i18n/catalog-completeness.test.ts` fails when a locale lacks a file or
a key, or when a key's `{{placeholder}}` set differs between locales.

## Namespaces

| File            | Purpose                                                                    | Key shape                                             |
| --------------- | -------------------------------------------------------------------------- | ----------------------------------------------------- |
| `commands.json` | Slash command and context-menu text, also sent to Discord as localizations | See [Command keys](#command-keys)                     |
| `errors.json`   | User-facing text of `DomainError.messageKey` and other error replies       | `<error_class>.<reason>`, e.g. `llm.rate_limited`     |
| `replies.json`  | Every other user-facing reply; the default namespace                       | `<feature>.<purpose>`, e.g. `announce.list_separator` |

### Command keys

Every entry is keyed by command name:

- `<command>.description`: the command description. A context-menu command has
  `<command>.name`, its display name, instead.
- `<command>.options.<opt>.description`, plus `<command>.options.<opt>.choices.<value>` for a choice label.
- `<command>.subcommands.<sub>.description` and `<command>.subcommands.<sub>.options.<opt>.description`.
- `<command>.groups.<group>.description`, whose subcommands nest the same way under
  `<command>.groups.<group>.subcommands.<sub>`.

## Key naming

- Address a key as `<namespace>:<feature>.<purpose>`, e.g. `t('replies:announce.list_separator')`.
  The namespace is joined with a colon; the rest is dot-separated. `replies` is the default
  namespace, so its prefix may be omitted.
- Use `snake_case` words and no spaces or CJK in keys. `settings.parameter.*` keys mirror
  setting ids and keep their camelCase.
- Interpolate with i18next `{{placeholder}}` (double braces, not ICU single braces). Plurals use
  i18next plural suffixes (`<key>_one`, `<key>_other`).

## zh-TW wording

- Use Taiwan terms: 使用者 (not 用戶), 檔案, 設定, 伺服器 for a Discord guild, 身分組 for a role.
- Use full-width punctuation in Chinese sentences (，。：！？「」).
- Put a half-width space between Chinese and Latin text or numbers; prefer `bot` to 機器人 in
  UI text.

## Enforcement

The CJK-literal scanner (`test/i18n/no-literal-cjk.test.ts`) fails the build on a CJK literal
in `src/handlers/`, `src/plugins/`, `src/application/`, `src/bot/` or `src/infra/`; comment
lines are skipped. Every user-facing string must reach Discord through the translator
(`translator.t(key, params)`). Annotate a genuinely unavoidable literal with
`// i18n-ignore: <reason>`.

## Adding a new language

1. Create `src/i18n/locales/<locale>/{commands,errors,replies}.json` mirroring the existing keys.
2. Add the literal to the `Locale` union in `src/core/i18n/translator.ts`.
3. Register the locale in `src/core/i18n/locale-resolver.ts` (`SUPPORTED` set, plus
   `normalizeDiscordLocale` mapping if Discord sends a regional variant).
4. Run `npm run test:i18n`; the catalog-completeness test fails until every key is translated.
