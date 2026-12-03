import type { CommandLocalizations } from './command';

/** The setters every option builder shares. */
export interface DescribedOption {
  setName(name: string): this;
  setDescription(description: string): this;
  setDescriptionLocalizations(localizations: CommandLocalizations | null): this;
  setRequired(required: boolean): this;
}

/** Discord's length limit for descriptions and choice names, in every locale. */
const MAX_LOCALIZED_LENGTH = 100;

/**
 * `localizations` as Discord's localization map, or `null` when there are
 * none. Fails on an empty or over-long entry, which Discord would reject
 * for the whole command with an opaque REST 400, so a catalog text that
 * outgrew the limit is caught by the unit suite instead.
 */
export const checkedLocalizations = (
  commandName: string,
  localizations: CommandLocalizations | undefined,
): CommandLocalizations | null => {
  if (localizations === undefined) return null;
  for (const [locale, text] of Object.entries(localizations)) {
    if (text.length === 0 || text.length > MAX_LOCALIZED_LENGTH) {
      throw new TypeError(
        `command "${commandName}": ${locale} text must be 1-${MAX_LOCALIZED_LENGTH} characters: ${text}`,
      );
    }
  }
  return localizations;
};
