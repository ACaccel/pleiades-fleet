/**
 * Per-model request capabilities for providers whose models disagree on
 * which request fields they accept.
 *
 * Anthropic is the only provider that needs this today: newer Claude
 * models reject sampling parameters with HTTP 400, and the dynamic-filtering
 * web-search tool exists only on some models. Both maps are allowlists of
 * models known to support the feature, so an id this table has never seen
 * (a model released after this code) gets the conservative request shape:
 * no `temperature`, and the basic web-search tool.
 *
 * Source: Anthropic model documentation, verified 2026-11.
 */

/**
 * Claude models that still accept `temperature`. Every later model either
 * rejects sampling parameters outright (Opus 4.7+, Opus 5.x, Sonnet 5, Fable)
 * or rejects any non-default value (Sonnet 5.5, Haiku 5.5).
 */
const ANTHROPIC_TEMPERATURE_MODELS: ReadonlySet<string> = new Set([
  'claude-opus-4-6',
  'claude-opus-4-5',
  'claude-sonnet-4-6',
  'claude-haiku-4-5',
]);

/**
 * Claude models that accept the `web_search_20260209` tool (dynamic
 * filtering). The remaining models, Haiku 5.5 included, keep
 * `web_search_20250305`.
 */
const ANTHROPIC_DYNAMIC_WEB_SEARCH_MODELS: ReadonlySet<string> = new Set([
  'claude-fable-5-2',
  'claude-fable-5-1',
  'claude-fable-5',
  'claude-opus-5-5',
  'claude-opus-5',
  'claude-opus-4-8',
  'claude-opus-4-7',
  'claude-opus-4-6',
  'claude-sonnet-5-5',
  'claude-sonnet-5',
  'claude-sonnet-4-6',
]);

export type AnthropicWebSearchToolType = 'web_search_20250305' | 'web_search_20260209';

/** Older Claude ids carry a snapshot date (`claude-haiku-4-5-20251001`). */
const withoutSnapshotDate = (model: string): string => model.replace(/-\d{8}$/u, '');

/** Whether a request to this Claude model may carry `temperature`. */
export const anthropicAcceptsTemperature = (model: string): boolean =>
  ANTHROPIC_TEMPERATURE_MODELS.has(withoutSnapshotDate(model));

/** The web-search server-tool version this Claude model accepts. */
export const anthropicWebSearchToolType = (model: string): AnthropicWebSearchToolType =>
  ANTHROPIC_DYNAMIC_WEB_SEARCH_MODELS.has(withoutSnapshotDate(model))
    ? 'web_search_20260209'
    : 'web_search_20250305';

/**
 * Whether the provider applies the member's temperature setting to this
 * model. Providers other than Anthropic always send it. `provider` is a
 * plain string because stored settings are not narrowed to
 * `LLMProviderName`.
 */
export const modelHonorsTemperature = (provider: string, model: string): boolean =>
  provider !== 'anthropic' || anthropicAcceptsTemperature(model);
