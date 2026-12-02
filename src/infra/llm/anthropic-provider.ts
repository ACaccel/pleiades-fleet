/**
 * Anthropic LLM provider adapter.
 *
 * Uses the official `@anthropic-ai/sdk`. Web search uses the server-side
 * web-search tool in the version the model accepts. No request carries
 * `temperature`: the SDK's API version rejects it on every model (see
 * `model-capabilities.ts`).
 *
 * Models that think by default get a larger output budget and low effort,
 * so a thinking pass cannot use up the budget meant for the reply. A turn
 * the server pauses during web search is resumed a bounded number of
 * times.
 *
 * Errors funnel through {@link translateProviderError} so 401 / 429 /
 * 5xx / context-too-long surface as typed {@link LlmProviderError}
 * sub-codes.
 */
import Anthropic from '@anthropic-ai/sdk';

import { emptyResponseError, translateProviderError } from './error-translator';
import { anthropicThinksByDefault, anthropicWebSearchToolType } from './model-capabilities';
import { LLM_MAX_RETRIES, LLM_REQUEST_TIMEOUT_MS } from './request-limits';
import type { LLMMessage, LLMProvider, LLMResult, LLMSettings, LLMUsage } from './types';

const OPERATION = 'AnthropicProvider.chat';
/** Output budget of a model that answers without thinking first. */
const MAX_TOKENS = 4096;
/**
 * Output budget of a model that thinks by default: thinking and the reply
 * share it. It stays below the size at which the SDK requires streaming.
 */
const THINKING_MAX_TOKENS = 16_000;
/** Resumptions of a turn the server paused (`pause_turn`) before giving up. */
const MAX_CONTINUATIONS = 2;

const addUsage = (
  total: LLMUsage | null,
  usage: Anthropic.Usage | null | undefined,
): LLMUsage | null =>
  usage === null || usage === undefined
    ? total
    : {
        inputTokens: (total?.inputTokens ?? 0) + usage.input_tokens,
        outputTokens: (total?.outputTokens ?? 0) + usage.output_tokens,
      };

export class AnthropicProvider implements LLMProvider {
  public readonly supportsWebSearch = true;

  private readonly client: Anthropic;

  public constructor(apiKey?: string, client?: Anthropic) {
    this.client =
      client ??
      new Anthropic({ apiKey, timeout: LLM_REQUEST_TIMEOUT_MS, maxRetries: LLM_MAX_RETRIES });
  }

  public async chat(messages: readonly LLMMessage[], settings: LLMSettings): Promise<LLMResult> {
    try {
      const tools: Anthropic.ToolUnion[] = settings.webSearch
        ? [{ type: anthropicWebSearchToolType(settings.model), name: 'web_search' }]
        : [];
      const thinks = anthropicThinksByDefault(settings.model);
      const request = {
        model: settings.model,
        max_tokens: thinks ? THINKING_MAX_TOKENS : MAX_TOKENS,
        // Chat replies are short; low effort keeps thinking brief.
        ...(thinks ? { output_config: { effort: 'low' as const } } : {}),
        ...(settings.systemPrompt.length > 0 ? { system: settings.systemPrompt } : {}),
        ...(tools.length > 0 ? { tools } : {}),
      };
      const content: Anthropic.ContentBlock[] = [];
      // Every request of the turn is billed, so usage sums them.
      let usage: LLMUsage | null = null;
      for (let continuation = 0; ; continuation += 1) {
        // A paused turn resumes from its own content: the server continues
        // the turn when the request ends with that assistant message.
        const response = await this.client.messages.create({
          ...request,
          messages:
            content.length === 0
              ? [...messages]
              : [...messages, { role: 'assistant', content: [...content] }],
        });
        content.push(...response.content);
        usage = addUsage(usage, response.usage);
        if (response.stop_reason !== 'pause_turn' || continuation === MAX_CONTINUATIONS) break;
      }
      // Extract text from the content blocks, ignoring thinking and tool blocks.
      const text = content
        .filter((block): block is Anthropic.TextBlock => block.type === 'text')
        .map((block) => block.text)
        .join('');
      if (text.length === 0) {
        throw emptyResponseError('anthropic', OPERATION);
      }
      return { content: text, usage };
    } catch (err: unknown) {
      throw translateProviderError('anthropic', OPERATION, err);
    }
  }
}
