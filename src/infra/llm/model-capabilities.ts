/**
 * Per-model request capabilities for providers whose models disagree on
 * which request fields they accept.
 *
 * Anthropic: the SDK sends API version `2026-10-21`, which rejects
 * sampling parameters (`temperature`, `top_p`, `top_k`) with HTTP 400 on
 * every model, so no Anthropic request carries `temperature`. The
 * dynamic-filtering web-search tool exists only on some models; that map
 * is an allowlist, so an id this table has never seen (a model released
 * after this code) gets the basic web-search tool.
 *
 * Sources: Anthropic model documentation, verified 2026-11; API version
 * from the installed `@anthropic-ai/sdk` 1.x.
 */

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

/** The web-search server-tool version this Claude model accepts. */
export const anthropicWebSearchToolType = (model: string): AnthropicWebSearchToolType =>
  ANTHROPIC_DYNAMIC_WEB_SEARCH_MODELS.has(withoutSnapshotDate(model))
    ? 'web_search_20260209'
    : 'web_search_20250305';

/**
 * Whether the provider applies the member's temperature setting to this
 * model. Anthropic never does; other providers always send it. `provider`
 * is a plain string because stored settings are not narrowed to
 * `LLMProviderName`.
 */
export const modelHonorsTemperature = (provider: string, _model: string): boolean =>
  provider !== 'anthropic';
