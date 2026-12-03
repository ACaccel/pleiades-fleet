import i18next, { type i18n as I18NextInstance } from 'i18next';
import {
  DEFAULT_LOCALE,
  MissingTranslationError,
  type Locale,
  type TranslationKey,
  type TranslationParams,
  type Translator,
} from './translator';

const NAMESPACES = ['commands', 'errors', 'replies'] as const;
type Namespace = (typeof NAMESPACES)[number];

export type CatalogResources = Readonly<
  Record<Locale, Readonly<Record<Namespace, Record<string, unknown>>>>
>;

/** Told once per key that no catalog, including the fallback, defines it. */
export type MissingKeyHandler = (key: TranslationKey, locale: Locale) => void;

/** Set by i18next's missing-key callback during one `t` call. */
interface MissLookup {
  missed: boolean;
}

/**
 * Default Translator implementation backed by i18next.
 *
 * Initialised from in-memory catalogs that the caller assembles from the
 * JSON files under `src/i18n/locales/`. Kept intentionally small —
 * i18next handles interpolation, fallback, and nested key lookup.
 *
 * Placeholder syntax: i18next default `{{name}}` (NOT single-brace ICU).
 * Escape invariant: `interpolation.escapeValue: false` because Discord
 * renders backslash escapes literally; every catalog entry is hand-authored
 * and never user-supplied, so the XSS-style escaping is harmful here.
 */
export class I18NextTranslator implements Translator {
  private readonly instance: I18NextInstance;
  private readonly resources: CatalogResources;
  private readonly fallback: Locale;
  private readonly lookup: MissLookup;
  private readonly onMissingKey: MissingKeyHandler | undefined;
  private readonly reportedKeys = new Set<TranslationKey>();

  private constructor(
    instance: I18NextInstance,
    resources: CatalogResources,
    fallback: Locale,
    lookup: MissLookup,
    onMissingKey: MissingKeyHandler | undefined,
  ) {
    this.instance = instance;
    this.resources = resources;
    this.fallback = fallback;
    this.lookup = lookup;
    this.onMissingKey = onMissingKey;
  }

  public static async create(
    resources: CatalogResources,
    fallbackLocale: Locale = DEFAULT_LOCALE,
    onMissingKey?: MissingKeyHandler,
  ): Promise<I18NextTranslator> {
    const instance = i18next.createInstance();
    const lookup: MissLookup = { missed: false };
    await instance.init({
      lng: fallbackLocale,
      fallbackLng: fallbackLocale,
      defaultNS: 'replies',
      ns: [...NAMESPACES],
      resources: resources as never,
      interpolation: { escapeValue: false },
      returnNull: false,
      // Some entries are intentionally empty (an English unit word, an
      // optional flavour line); i18next 24+ treats '' as missing by default.
      returnEmptyString: true,
      // i18next calls the handler synchronously from `t` when no catalog,
      // fallback included, has the key; `t` reads the flag right after.
      saveMissing: true,
      missingKeyHandler: () => {
        lookup.missed = true;
      },
    });
    return new I18NextTranslator(instance, resources, fallbackLocale, lookup, onMissingKey);
  }

  /** A key no catalog defines returns itself and is reported once. */
  public t(key: TranslationKey, params?: TranslationParams, locale?: Locale): string {
    this.lookup.missed = false;
    const text = this.instance.t(key, { ...(params ?? {}), lng: locale });
    if (!this.lookup.missed) return text;
    if (!this.reportedKeys.has(key)) {
      this.reportedKeys.add(key);
      this.onMissingKey?.(key, locale ?? this.fallback);
    }
    return key;
  }

  public tStrict(key: TranslationKey, params?: TranslationParams, locale?: Locale): string {
    const requested = locale ?? this.fallback;
    if (!this.instance.exists(key, { lng: requested })) {
      throw new MissingTranslationError(key, requested);
    }
    return this.t(key, params, locale);
  }

  public listMissingKeys(reference: Locale): Record<Locale, readonly string[]> {
    const referenceKeys = collectLeafKeys(this.resources[reference]);
    const result: Partial<Record<Locale, readonly string[]>> = {};
    for (const locale of Object.keys(this.resources) as Locale[]) {
      if (locale === reference) {
        result[locale] = [];
        continue;
      }
      const localeKeys = new Set(collectLeafKeys(this.resources[locale]));
      result[locale] = referenceKeys.filter((k) => !localeKeys.has(k));
    }
    return result as Record<Locale, readonly string[]>;
  }
}

const collectLeafKeys = (
  catalog: Readonly<Record<Namespace, Record<string, unknown>>>,
): string[] => {
  const keys: string[] = [];
  for (const ns of NAMESPACES) {
    walk(catalog[ns], `${ns}:`, keys);
  }
  return keys.sort();
};

const walk = (node: unknown, prefix: string, out: string[]): void => {
  if (node === null || typeof node !== 'object') {
    out.push(prefix.replace(/\.$/, ''));
    return;
  }
  for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
    const next = prefix.endsWith(':') ? `${prefix}${k}` : `${prefix}.${k}`;
    if (v !== null && typeof v === 'object') {
      walk(v, `${next}.`, out);
    } else {
      out.push(next);
    }
  }
};
