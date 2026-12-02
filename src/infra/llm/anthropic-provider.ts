/**
 * Anthropic LLM provider adapter.
 *
 * Uses the official `@anthropic-ai/sdk`. Web search uses the server-side
 * web-search tool in the version the model accepts. No request carries
 * `temperature`: the SDK's API version rejects it on every model (see
 * `model-capabilities.ts`).
 * Errors funnel through
 * {@link translateProviderError} so 401 / 429 / 5xx / context-too-long
 * surface as typed {@link LlmProviderError} sub-codes.
 */
import Anthropic from '@anthropic-ai/sdk';

import { emptyResponseError, translateProviderError } from './error-translator';
import { anthropicWebSearchToolType } from './model-capabilities';
import { LLM_MAX_RETRIES, LLM_REQUEST_TIMEOUT_MS } from './request-limits';
import type { LLMMessage, LLMProvider, LLMResult, LLMSettings } from './types';

const OPERATION = 'AnthropicProvider.chat';
const MAX_TOKENS = 4096;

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
      const response = await this.client.messages.create({
        model: settings.model,
        max_tokens: MAX_TOKENS,
        ...(settings.systemPrompt.length > 0 ? { system: settings.systemPrompt } : {}),
        messages: [...messages],
        ...(tools.length > 0 ? { tools } : {}),
      });
      // Extract text from the content blocks, ignoring tool-use blocks.
      const text = response.content
        .filter((block): block is Anthropic.TextBlock => block.type === 'text')
        .map((block) => block.text)
        .join('');
      if (text.length === 0) {
        throw emptyResponseError('anthropic', OPERATION);
      }
      const u = response.usage;
      return {
        content: text,
        usage:
          u === null || u === undefined
            ? null
            : { inputTokens: u.input_tokens, outputTokens: u.output_tokens },
      };
    } catch (err: unknown) {
      throw translateProviderError('anthropic', OPERATION, err);
    }
  }
}
