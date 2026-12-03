/**
 * `LLMService.chat` keeps recoverable failures on the Result rail and lets
 * programmer errors throw: a missing key or provider failure comes back as a
 * typed error, a provider that lacks web search is a bug and throws.
 */
import { describe, expect, it, vi } from 'vitest';

import { LlmProviderError } from '../../../../src/core/errors';
import {
  LLMService,
  LlmProviderRegistry,
  type LLMMessage,
  type LLMProvider,
  type LLMResult,
  type LLMSettings,
} from '../../../../src/infra/llm';

const messages: readonly LLMMessage[] = [{ role: 'user', content: 'hi' }];

const settings = (overrides: Partial<LLMSettings> = {}): LLMSettings => ({
  provider: 'openai',
  model: 'gpt-5-nano',
  temperature: 1,
  systemPrompt: '',
  webSearch: false,
  ...overrides,
});

const providerOf = (
  chat: LLMProvider['chat'],
  supportsWebSearch = true,
): LLMProvider & { readonly chat: ReturnType<typeof vi.fn> } => ({
  supportsWebSearch,
  chat: vi.fn(chat),
});

const serviceFor = (provider: LLMProvider, apiKey: string | null = 'sk-test'): LLMService =>
  new LLMService(
    new LlmProviderRegistry([['openai', () => provider]], { openai: apiKey ?? undefined }),
  );

const answer: LLMResult = { content: 'hello', usage: { inputTokens: 1, outputTokens: 2 } };

describe('LLMService.chat', () => {
  it('returns the provider answer and forwards messages and settings untouched', async () => {
    const provider = providerOf(async () => answer);

    const result = await serviceFor(provider).chat(messages, settings());

    expect(result).toEqual({ ok: true, value: answer });
    expect(provider.chat).toHaveBeenCalledWith(messages, settings());
  });

  it('reports a missing API key as a typed error without calling the provider', async () => {
    const provider = providerOf(async () => answer);

    const result = await serviceFor(provider, null).chat(messages, settings());

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('LLM_INVALID_API_KEY');
    expect(result.error.messageParams).toEqual({ provider: 'openai', envVar: 'OPENAI_API_KEY' });
    expect(provider.chat).not.toHaveBeenCalled();
  });

  it('passes a provider-translated error through unchanged', async () => {
    const failure = new LlmProviderError({
      code: 'LLM_RATE_LIMITED',
      messageKey: 'errors:llm.rate_limited',
      messageParams: { provider: 'openai' },
      context: { operation: 'test' },
    });
    const provider = providerOf(async () => Promise.reject(failure));

    const result = await serviceFor(provider).chat(messages, settings());

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toBe(failure);
  });

  it.each([
    ['an Error', new Error('socket hang up'), 'socket hang up'],
    ['a non-Error value', 'plain string', 'plain string'],
  ])(
    'wraps %s escaping a provider as LLM_UNKNOWN with the cause kept',
    async (_, thrown, detail) => {
      const provider = providerOf(async () => Promise.reject(thrown));

      const result = await serviceFor(provider).chat(messages, settings());

      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.code).toBe('LLM_UNKNOWN');
      expect(result.error.messageKey).toBe('errors:llm.unknown');
      expect(result.error.messageParams).toEqual({ provider: 'openai' });
      expect(result.error.context).toMatchObject({ operation: 'LLMService.chat', detail });
      expect(result.error.cause).toBe(thrown);
    },
  );

  it('throws rather than returning an error when web search is asked of a provider without it', async () => {
    const provider = providerOf(async () => answer, false);

    await expect(
      serviceFor(provider).chat(messages, settings({ webSearch: true })),
    ).rejects.toThrow(/does not support web search/);
    expect(provider.chat).not.toHaveBeenCalled();
  });

  it('allows a provider without web search when the request does not ask for it', async () => {
    const provider = providerOf(async () => answer, false);

    const result = await serviceFor(provider).chat(messages, settings({ webSearch: false }));

    expect(result.ok).toBe(true);
  });
});
