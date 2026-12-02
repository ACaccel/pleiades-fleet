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
 * OpenAI: the gpt-5 family and the o-series are reasoning models that
 * reject a non-default `temperature` with HTTP 400. Only the older chat
 * families accept it; the list is an allowlist, so an unknown model is
 * sent no `temperature` and samples at its default.
 *
 * Sources: Anthropic and OpenAI model documentation, verified 2026-11;
 * API version from the installed `@anthropic-ai/sdk` 1.x.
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

/**
 * Claude models that think before answering unless told otherwise. Their
 * thinking shares the output budget with the reply, so requests to them
 * get a larger budget and low effort. Each accepts `output_config.effort`.
 */
const ANTHROPIC_DEFAULT_THINKING_MODELS: ReadonlySet<string> = new Set([
  'claude-fable-5-2',
  'claude-fable-5-1',
  'claude-fable-5',
  'claude-opus-5-5',
  'claude-opus-5',
  'claude-sonnet-5-5',
  'claude-sonnet-5',
  'claude-haiku-5-5',
]);

export type AnthropicWebSearchToolType = 'web_search_20250305' | 'web_search_20260209';

/** Older Claude ids carry a snapshot date (`claude-haiku-4-5-20251001`). */
const withoutSnapshotDate = (model: string): string => model.replace(/-\d{8}$/u, '');

/** Whether this Claude model thinks by default (and accepts `effort`). */
export const anthropicThinksByDefault = (model: string): boolean =>
  ANTHROPIC_DEFAULT_THINKING_MODELS.has(withoutSnapshotDate(model));

/** The web-search server-tool version this Claude model accepts. */
export const anthropicWebSearchToolType = (model: string): AnthropicWebSearchToolType =>
  ANTHROPIC_DYNAMIC_WEB_SEARCH_MODELS.has(withoutSnapshotDate(model))
    ? 'web_search_20260209'
    : 'web_search_20250305';

/** OpenAI model families that accept a non-default `temperature`. */
const OPENAI_TEMPERATURE_PREFIXES: readonly string[] = ['gpt-4', 'gpt-3.5', 'chatgpt-4o'];

/** Whether a request to this OpenAI model may carry `temperature`. */
export const openaiAcceptsTemperature = (model: string): boolean =>
  OPENAI_TEMPERATURE_PREFIXES.some((prefix) => model.startsWith(prefix));

/**
 * Whether the provider applies the member's temperature setting to this
 * model. Anthropic never does, OpenAI only for the models above, and the
 * other providers always send it. `provider` is a plain string because
 * stored settings are not narrowed to `LLMProviderName`.
 */
export const modelHonorsTemperature = (provider: string, model: string): boolean => {
  if (provider === 'anthropic') return false;
  if (provider === 'openai') return openaiAcceptsTemperature(model);
  return true;
};
