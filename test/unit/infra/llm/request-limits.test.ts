import type Anthropic from '@anthropic-ai/sdk';
import type OpenAI from 'openai';
import { describe, expect, it } from 'vitest';

import { AnthropicProvider, OpenAIProvider, XAIProvider } from '../../../../src/infra/llm';
import { LLM_MAX_RETRIES, LLM_REQUEST_TIMEOUT_MS } from '../../../../src/infra/llm/request-limits';

/** The SDK client a provider built for itself. */
const clientOf = <C>(provider: object): C => (provider as { client: C }).client;

describe('LLM request limits', () => {
  it('bounds each attempt and allows one retry', () => {
    expect(LLM_REQUEST_TIMEOUT_MS).toBe(60_000);
    expect(LLM_MAX_RETRIES).toBe(1);
  });

  it('applies the limits to the Anthropic client', () => {
    const client = clientOf<Anthropic>(new AnthropicProvider('sk-test'));
    expect(client.timeout).toBe(LLM_REQUEST_TIMEOUT_MS);
    expect(client.maxRetries).toBe(LLM_MAX_RETRIES);
  });

  it.each([
    ['openai', () => new OpenAIProvider('sk-test')],
    ['xai', () => new XAIProvider('xai-test')],
  ])('applies the limits to the %s client', (_name, build) => {
    const client = clientOf<OpenAI>(build());
    expect(client.timeout).toBe(LLM_REQUEST_TIMEOUT_MS);
    expect(client.maxRetries).toBe(LLM_MAX_RETRIES);
  });
});
