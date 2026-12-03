/**
 * Request shaping and response mapping shared by the OpenAI and xAI
 * adapters, driven through a fake SDK client (the wire-level error
 * translation is pinned by the nock contract tests).
 */
import type OpenAI from 'openai';
import { describe, expect, it, vi } from 'vitest';

import { LlmProviderError } from '../../../../src/core/errors';
import { OpenAIProvider, XAIProvider, type LLMSettings } from '../../../../src/infra/llm';

const settings = (overrides: Partial<LLMSettings> = {}): LLMSettings => ({
  provider: 'openai',
  model: 'gpt-4o',
  temperature: 0.4,
  systemPrompt: '',
  webSearch: false,
  ...overrides,
});

const user = [{ role: 'user' as const, content: 'hi' }];

interface FakeReplies {
  readonly completion?: unknown;
  readonly response?: unknown;
}

const fakeClient = (replies: FakeReplies) => {
  const completions = vi.fn(async (_body: Record<string, unknown>) => replies.completion);
  const responses = vi.fn(async (_body: Record<string, unknown>) => replies.response);
  const client = {
    chat: { completions: { create: completions } },
    responses: { create: responses },
  } as unknown as OpenAI;
  return { client, completions, responses };
};

const completion = (content: string | null | undefined, usage?: unknown) => ({
  choices: [{ message: { content } }],
  usage,
});

const rejectedWith = async (promise: Promise<unknown>): Promise<LlmProviderError> => {
  const error: unknown = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(LlmProviderError);
  return error as LlmProviderError;
};

describe('OpenAICompatibleProvider chat completions', () => {
  it('sends the system prompt first, then the history, and maps content and usage', async () => {
    const { client, completions } = fakeClient({
      completion: completion('hello', { prompt_tokens: 7, completion_tokens: 3 }),
    });

    const result = await new OpenAIProvider('k', client).chat(
      user,
      settings({ systemPrompt: 'Be brief.' }),
    );

    expect(result).toEqual({ content: 'hello', usage: { inputTokens: 7, outputTokens: 3 } });
    expect(completions).toHaveBeenCalledWith({
      model: 'gpt-4o',
      temperature: 0.4,
      messages: [{ role: 'system', content: 'Be brief.' }, ...user],
    });
  });

  it('omits the system message when the prompt is empty', async () => {
    const { client, completions } = fakeClient({ completion: completion('ok') });

    await new OpenAIProvider('k', client).chat(user, settings());

    expect(completions.mock.calls[0]?.[0]['messages']).toEqual(user);
  });

  it('reports null usage when the API sends none', async () => {
    const { client } = fakeClient({ completion: completion('ok', null) });

    const result = await new OpenAIProvider('k', client).chat(user, settings());

    expect(result.usage).toBeNull();
  });

  it('drops temperature for models that reject it, and keeps it for xAI', async () => {
    const openai = fakeClient({ completion: completion('ok') });
    const xai = fakeClient({ completion: completion('ok') });

    await new OpenAIProvider('k', openai.client).chat(user, settings({ model: 'gpt-5-nano' }));
    await new XAIProvider('k', xai.client).chat(
      user,
      settings({ provider: 'xai', model: 'grok-4' }),
    );

    expect(openai.completions.mock.calls[0]?.[0]).not.toHaveProperty('temperature');
    expect(xai.completions.mock.calls[0]?.[0]).toMatchObject({ temperature: 0.4 });
  });

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['empty', ''],
  ])('translates %s content into LLM_EMPTY_RESPONSE', async (_, content) => {
    const { client } = fakeClient({ completion: completion(content) });

    const error = await rejectedWith(new OpenAIProvider('k', client).chat(user, settings()));

    expect(error.code).toBe('LLM_EMPTY_RESPONSE');
    expect(error.context).toMatchObject({ operation: 'OpenAIProvider.chat.chat_completions' });
  });

  it('translates a response with no choices the same way', async () => {
    const { client } = fakeClient({ completion: { choices: [] } });

    const error = await rejectedWith(new XAIProvider('k', client).chat(user, settings()));

    expect(error.code).toBe('LLM_EMPTY_RESPONSE');
    expect(error.messageParams).toMatchObject({ provider: 'xai' });
  });

  it('translates an SDK failure into a typed provider error', async () => {
    const { client, completions } = fakeClient({});
    completions.mockRejectedValueOnce(new Error('connection reset'));

    const error = await rejectedWith(new OpenAIProvider('k', client).chat(user, settings()));

    expect(error.code).not.toBe('LLM_EMPTY_RESPONSE');
    expect(error.context).toMatchObject({ operation: 'OpenAIProvider.chat' });
  });
});

describe('OpenAICompatibleProvider web search', () => {
  it('uses the Responses API with the provider web-search tool', async () => {
    const openai = fakeClient({
      response: { output_text: 'found', usage: { input_tokens: 4, output_tokens: 2 } },
    });
    const xai = fakeClient({ response: { output_text: 'found', usage: null } });

    const viaOpenai = await new OpenAIProvider('k', openai.client).chat(
      user,
      settings({ webSearch: true, systemPrompt: 'Cite sources.' }),
    );
    const viaXai = await new XAIProvider('k', xai.client).chat(
      user,
      settings({ provider: 'xai', model: 'grok-4', webSearch: true }),
    );

    expect(viaOpenai).toEqual({ content: 'found', usage: { inputTokens: 4, outputTokens: 2 } });
    expect(viaXai.usage).toBeNull();
    expect(openai.completions).not.toHaveBeenCalled();
    expect(openai.responses).toHaveBeenCalledWith({
      model: 'gpt-4o',
      temperature: 0.4,
      tools: [{ type: 'web_search_preview' }],
      input: [{ role: 'system', content: 'Cite sources.' }, ...user],
    });
    expect(xai.responses.mock.calls[0]?.[0]).toMatchObject({
      tools: [{ type: 'web_search' }],
      input: user,
    });
  });

  it.each([
    ['empty', ''],
    ['null', null],
  ])('translates %s output text into LLM_EMPTY_RESPONSE', async (_, output) => {
    const { client } = fakeClient({ response: { output_text: output } });

    const error = await rejectedWith(
      new OpenAIProvider('k', client).chat(user, settings({ webSearch: true })),
    );

    expect(error.code).toBe('LLM_EMPTY_RESPONSE');
    expect(error.context).toMatchObject({ operation: 'OpenAIProvider.chat.responses' });
  });
});
