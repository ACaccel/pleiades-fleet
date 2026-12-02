/**
 * Gemini LLM provider adapter.
 *
 * Uses `@google/genai`. `generateContent` takes the whole conversation as
 * `contents`, with the assistant turns under the `model` role. Errors
 * funnel through {@link translateProviderError}.
 */
import { GoogleGenAI, type Content, type GenerateContentConfig } from '@google/genai';

import { emptyResponseError, translateProviderError } from './error-translator';
import { LLM_MAX_RETRIES, LLM_REQUEST_TIMEOUT_MS } from './request-limits';
import type { LLMMessage, LLMProvider, LLMResult, LLMSettings } from './types';

const OPERATION = 'GeminiProvider.chat';

export class GeminiProvider implements LLMProvider {
  public readonly supportsWebSearch = true;

  private readonly client: GoogleGenAI;

  public constructor(apiKey?: string, client?: GoogleGenAI) {
    // The SDK applies the timeout to each attempt by aborting it.
    this.client =
      client ??
      new GoogleGenAI({
        apiKey,
        httpOptions: {
          timeout: LLM_REQUEST_TIMEOUT_MS,
          retryOptions: { attempts: LLM_MAX_RETRIES + 1 },
        },
      });
  }

  public async chat(messages: readonly LLMMessage[], settings: LLMSettings): Promise<LLMResult> {
    try {
      if (messages.length === 0) {
        // Programmer error: caller passed an empty messages array.
        // DomainError taxonomy reserves itself for boundary failures;
        // this is a contract violation by upstream code (the plugin
        // would never knowingly call chat() with no messages).
        throw new TypeError('GeminiProvider.chat: no messages provided');
      }
      const contents: Content[] = messages.map((msg) => ({
        role: msg.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: msg.content }],
      }));
      const config: GenerateContentConfig = {
        temperature: settings.temperature,
        ...(settings.systemPrompt.length > 0 ? { systemInstruction: settings.systemPrompt } : {}),
        ...(settings.webSearch ? { tools: [{ googleSearch: {} }] } : {}),
      };
      const response = await this.client.models.generateContent({
        model: settings.model,
        contents,
        config,
      });
      const text = response.text ?? '';
      if (text.length === 0) {
        throw emptyResponseError('gemini', OPERATION);
      }
      const meta = response.usageMetadata;
      return {
        content: text,
        usage:
          meta === undefined
            ? null
            : {
                inputTokens: meta.promptTokenCount ?? 0,
                outputTokens: meta.candidatesTokenCount ?? 0,
              },
      };
    } catch (err: unknown) {
      throw translateProviderError('gemini', OPERATION, err);
    }
  }
}
