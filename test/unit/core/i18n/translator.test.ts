import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_LOCALE,
  I18NextTranslator,
  isLocale,
  MissingTranslationError,
  SUPPORTED_LOCALES,
} from '../../../../src/core/i18n';

const resources = {
  'zh-TW': {
    commands: {},
    errors: {
      llm: { rate_limited: '請於 {{retryAfter}} 秒後再試。' },
      command: { not_found: '找不到指令 /{{name}}' },
      unexpected: '發生未預期錯誤。',
    },
    replies: {},
  },
  en: {
    commands: {},
    errors: {
      llm: { rate_limited: 'Try again in {{retryAfter}} seconds.' },
      command: { not_found: 'Command /{{name}} not found' },
    },
    replies: { unit_one: '', unit_other: '', flavor: '' },
  },
} as const;

describe('I18NextTranslator', () => {
  it('translates a key with interpolation for the default locale', async () => {
    const t = await I18NextTranslator.create(resources);
    expect(t.t('errors:llm.rate_limited', { retryAfter: 30 })).toBe('請於 30 秒後再試。');
  });

  it('translates for an explicit locale', async () => {
    const t = await I18NextTranslator.create(resources);
    expect(t.t('errors:llm.rate_limited', { retryAfter: 30 }, 'en')).toBe(
      'Try again in 30 seconds.',
    );
  });

  it('falls back to the default locale when a key is missing in the requested locale', async () => {
    const t = await I18NextTranslator.create(resources);
    expect(t.t('errors:unexpected', undefined, 'en')).toBe('發生未預期錯誤。');
  });

  it('returns the whole key and reports it once when no locale defines it', async () => {
    const onMissingKey = vi.fn();
    const t = await I18NextTranslator.create(resources, DEFAULT_LOCALE, onMissingKey);
    expect(t.t('errors:nope.absent')).toBe('errors:nope.absent');
    expect(t.t('errors:nope.absent', { count: 2 }, 'en')).toBe('errors:nope.absent');
    expect(t.t('replies:other.absent', undefined, 'en')).toBe('replies:other.absent');
    expect(onMissingKey.mock.calls).toEqual([
      ['errors:nope.absent', DEFAULT_LOCALE],
      ['replies:other.absent', 'en'],
    ]);
  });

  it('returns intentionally empty entries, plural ones included, without reporting them', async () => {
    const onMissingKey = vi.fn();
    const t = await I18NextTranslator.create(resources, DEFAULT_LOCALE, onMissingKey);
    expect(t.t('replies:flavor', undefined, 'en')).toBe('');
    expect(t.t('replies:unit', { count: 3 }, 'en')).toBe('');
    expect(t.t('errors:llm.rate_limited', { retryAfter: 1 }, 'en')).toBe('Try again in 1 seconds.');
    expect(onMissingKey).not.toHaveBeenCalled();
  });

  describe('tStrict', () => {
    it('returns the translation on hit', async () => {
      const t = await I18NextTranslator.create(resources);
      expect(t.tStrict('errors:llm.rate_limited', { retryAfter: 5 })).toBe('請於 5 秒後再試。');
    });

    it('throws MissingTranslationError when the key is absent everywhere', async () => {
      const t = await I18NextTranslator.create(resources);
      expect(() => t.tStrict('errors:totally.missing')).toThrow(MissingTranslationError);
    });
  });

  describe('listMissingKeys', () => {
    it('reports keys present in the reference locale but absent in others', async () => {
      const t = await I18NextTranslator.create(resources);
      const missing = t.listMissingKeys('zh-TW');
      expect(missing['zh-TW']).toEqual([]);
      expect(missing.en).toContain('errors:unexpected');
      expect(missing.en).not.toContain('errors:llm.rate_limited');
    });
  });
});

describe('isLocale / SUPPORTED_LOCALES', () => {
  it('SUPPORTED_LOCALES contains the default locale', () => {
    expect(SUPPORTED_LOCALES).toContain(DEFAULT_LOCALE);
  });

  it('accepts every supported locale', () => {
    for (const locale of SUPPORTED_LOCALES) {
      expect(isLocale(locale)).toBe(true);
    }
  });

  it.each([
    ['fr', 'unsupported language code'],
    ['EN', 'wrong case'],
    ['zh', 'partial tag'],
    ['', 'empty string'],
  ])('rejects %s (%s)', (value) => {
    expect(isLocale(value)).toBe(false);
  });

  it('rejects non-string inputs', () => {
    expect(isLocale(undefined)).toBe(false);
    expect(isLocale(null)).toBe(false);
    expect(isLocale(42)).toBe(false);
    expect(isLocale({})).toBe(false);
  });
});
