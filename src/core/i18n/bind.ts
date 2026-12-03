/**
 * Bind a Translator into a single-argument `t(key, params)` function, for
 * call sites that call `t('replies:x.y', {...})` many times or hand the
 * function to a renderer.
 */
import type { Translator, TranslationKey, TranslationParams } from './translator';

export type BoundTranslate = (key: TranslationKey, params?: TranslationParams) => string;

export const bindTranslator =
  (translator: Translator): BoundTranslate =>
  (key, params) =>
    translator.t(key, params);
