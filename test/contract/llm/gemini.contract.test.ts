import { GoogleGenAI } from '@google/genai';
import nock from 'nock';
import { describe, expect, it } from 'vitest';

import { GeminiProvider } from '../../../src/infra/llm';
import { expectLlmError, settings, setupNock } from './_helpers';

const BASE = 'https://generativelanguage.googleapis.com';
const MODEL = 'gemini-2.0-flash';
// SDK path includes the API version + the model + `:generateContent`.
// The key travels in the `x-goog-api-key` header; `.query(true)` keeps
// the match independent of any query string.
const GEN_PATH = new RegExp(`^/v1/models/${MODEL}:generateContent$`);

const buildProvider = (): GeminiProvider =>
  new GeminiProvider(
    'fake-key',
    new GoogleGenAI({ apiKey: 'fake-key', httpOptions: { retryOptions: { attempts: 1 } } }),
  );

const callerSettings = settings({ provider: 'gemini', model: MODEL });
const callerMessages = [{ role: 'user', content: 'hi' } as const];

describe('GeminiProvider contract', () => {
  setupNock();

  it('success: returns content + usage', async () => {
    nock(BASE)
      .post(GEN_PATH)
      .query(true)
      .reply(200, {
        candidates: [
          {
            content: { parts: [{ text: 'hello world' }], role: 'model' },
            finishReason: 'STOP',
          },
        ],
        usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 2, totalTokenCount: 7 },
      });
    const result = await buildProvider().chat(callerMessages, callerSettings);
    expect(result.content).toBe('hello world');
    expect(result.usage).toEqual({ inputTokens: 5, outputTokens: 2 });
  });

  it('sends the conversation, settings and search tool, with the key in a header', async () => {
    let body: Record<string, unknown> | undefined;
    nock(BASE, { reqheaders: { 'x-goog-api-key': 'fake-key' } })
      .post(GEN_PATH, (b: Record<string, unknown>) => {
        body = b;
        return true;
      })
      .query((query) => !('key' in query))
      .reply(200, {
        candidates: [{ content: { parts: [{ text: 'ok' }], role: 'model' }, finishReason: 'STOP' }],
      });
    const result = await buildProvider().chat(
      [
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: 'hello' },
        { role: 'user', content: 'news?' },
      ],
      settings({
        provider: 'gemini',
        model: MODEL,
        temperature: 0.4,
        systemPrompt: 'be brief',
        webSearch: true,
      }),
    );
    expect(result).toEqual({ content: 'ok', usage: null });
    expect(body).toMatchObject({
      contents: [
        { role: 'user', parts: [{ text: 'hi' }] },
        { role: 'model', parts: [{ text: 'hello' }] },
        { role: 'user', parts: [{ text: 'news?' }] },
      ],
      systemInstruction: { parts: [{ text: 'be brief' }] },
      generationConfig: { temperature: 0.4 },
      tools: [{ googleSearch: {} }],
    });
  });

  it('bounds each attempt of its own client with the shared request timeout', async () => {
    // The SDK announces the per-attempt timeout it enforces, in seconds.
    nock(BASE, { reqheaders: { 'x-server-timeout': '60' } })
      .post(GEN_PATH)
      .query(true)
      .reply(200, {
        candidates: [{ content: { parts: [{ text: 'ok' }], role: 'model' }, finishReason: 'STOP' }],
      });
    const result = await new GeminiProvider('fake-key').chat(callerMessages, callerSettings);
    expect(result.content).toBe('ok');
  });

  it('empty candidate text: translates to LLM_EMPTY_RESPONSE', async () => {
    nock(BASE)
      .post(GEN_PATH)
      .query(true)
      .reply(200, {
        candidates: [{ content: { parts: [], role: 'model' }, finishReason: 'STOP' }],
      });
    await expectLlmError(
      buildProvider().chat(callerMessages, callerSettings),
      'LLM_EMPTY_RESPONSE',
    );
  });

  it('401-ish (Gemini surfaces auth failures via 400 INVALID_ARGUMENT API key not valid): translates to LLM_INVALID_API_KEY', async () => {
    // Gemini occasionally responds with 401 too. Match the canonical
    // 401 path here; the legacy 400/API_KEY_INVALID variant is
    // surfaced as LLM_UNKNOWN today (acceptable — the message text
    // contains "API key not valid" which the translator does not yet
    // peek into; the contract test pins TODAY's behaviour).
    nock(BASE)
      .post(GEN_PATH)
      .query(true)
      .reply(401, {
        error: { code: 401, message: 'API key not valid', status: 'UNAUTHENTICATED' },
      });
    await expectLlmError(
      buildProvider().chat(callerMessages, callerSettings),
      'LLM_INVALID_API_KEY',
    );
  });

  it('429: translates to LLM_RATE_LIMITED', async () => {
    nock(BASE)
      .post(GEN_PATH)
      .query(true)
      .reply(429, {
        error: { code: 429, message: 'Quota exceeded', status: 'RESOURCE_EXHAUSTED' },
      });
    await expectLlmError(buildProvider().chat(callerMessages, callerSettings), 'LLM_RATE_LIMITED');
  });

  it('5xx: translates to LLM_UPSTREAM_5XX', async () => {
    nock(BASE)
      .post(GEN_PATH)
      .query(true)
      .reply(503, {
        error: { code: 503, message: 'Service unavailable', status: 'UNAVAILABLE' },
      });
    await expectLlmError(buildProvider().chat(callerMessages, callerSettings), 'LLM_UPSTREAM_5XX');
  });

  it('context-length-exceeded (400 with "maximum tokens" in message): translates to LLM_CONTEXT_TOO_LONG', async () => {
    nock(BASE)
      .post(GEN_PATH)
      .query(true)
      .reply(400, {
        error: {
          code: 400,
          message: 'The input token count exceeds the maximum tokens allowed by the model.',
          status: 'INVALID_ARGUMENT',
        },
      });
    await expectLlmError(
      buildProvider().chat(callerMessages, callerSettings),
      'LLM_CONTEXT_TOO_LONG',
    );
  });
});
