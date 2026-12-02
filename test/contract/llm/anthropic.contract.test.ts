import Anthropic from '@anthropic-ai/sdk';
import nock from 'nock';
import { describe, expect, it } from 'vitest';

import { AnthropicProvider } from '../../../src/infra/llm';
import { expectLlmError, settings, setupNock } from './_helpers';

const BASE = 'https://api.anthropic.com';
const MESSAGES_PATH = '/v1/messages';

const buildProvider = (): AnthropicProvider =>
  new AnthropicProvider(
    'sk-test',
    new Anthropic({ apiKey: 'sk-test', baseURL: BASE, maxRetries: 0 }),
  );

const callerSettings = settings({ provider: 'anthropic', model: 'claude-sonnet-4-6' });
const callerMessages = [{ role: 'user', content: 'hi' } as const];

const okReply = {
  id: 'msg_test',
  type: 'message',
  role: 'assistant',
  content: [{ type: 'text', text: 'ok' }],
  model: 'claude-test',
  stop_reason: 'end_turn',
  usage: { input_tokens: 1, output_tokens: 1 },
};

type SentBody = {
  temperature?: number;
  max_tokens?: number;
  output_config?: { effort?: string };
  messages?: Array<{ role: string; content: unknown }>;
  tools?: Array<{ type: string; name: string }>;
};

/** Send one chat and return the JSON body that reached the wire. */
const sentBody = async (
  model: string,
  overrides: { webSearch?: boolean; temperature?: number } = {},
): Promise<SentBody> => {
  let body: SentBody | undefined;
  nock(BASE)
    .post(MESSAGES_PATH, (b: SentBody) => {
      body = b;
      return true;
    })
    .reply(200, okReply);
  await buildProvider().chat(
    callerMessages,
    settings({ provider: 'anthropic', model, ...overrides }),
  );
  if (body === undefined) throw new Error('request body was not captured');
  return body;
};

describe('AnthropicProvider contract', () => {
  setupNock();

  it('success: returns content + usage', async () => {
    nock(BASE)
      .post(MESSAGES_PATH)
      .reply(200, {
        id: 'msg_test',
        type: 'message',
        role: 'assistant',
        content: [{ type: 'text', text: 'hello world' }],
        model: 'claude-sonnet-4-6',
        stop_reason: 'end_turn',
        usage: { input_tokens: 5, output_tokens: 2 },
      });

    const result = await buildProvider().chat(callerMessages, callerSettings);
    expect(result.content).toBe('hello world');
    expect(result.usage).toEqual({ inputTokens: 5, outputTokens: 2 });
  });

  it('401: translates to LLM_INVALID_API_KEY', async () => {
    nock(BASE)
      .post(MESSAGES_PATH)
      .reply(401, { type: 'error', error: { type: 'authentication_error', message: 'bad key' } });
    await expectLlmError(
      buildProvider().chat(callerMessages, callerSettings),
      'LLM_INVALID_API_KEY',
    );
  });

  it('429: translates to LLM_RATE_LIMITED', async () => {
    nock(BASE)
      .post(MESSAGES_PATH)
      .reply(429, { type: 'error', error: { type: 'rate_limit_error', message: 'slow down' } });
    await expectLlmError(buildProvider().chat(callerMessages, callerSettings), 'LLM_RATE_LIMITED');
  });

  it('5xx: translates to LLM_UPSTREAM_5XX', async () => {
    nock(BASE)
      .post(MESSAGES_PATH)
      .reply(503, { type: 'error', error: { type: 'api_error', message: 'unavailable' } });
    await expectLlmError(buildProvider().chat(callerMessages, callerSettings), 'LLM_UPSTREAM_5XX');
  });

  it('context-length-exceeded (400 invalid_request_error + message): translates to LLM_CONTEXT_TOO_LONG', async () => {
    nock(BASE)
      .post(MESSAGES_PATH)
      .reply(400, {
        type: 'error',
        error: {
          type: 'invalid_request_error',
          message: 'prompt is too long: 200000 tokens > 100000 maximum context length',
        },
      });
    await expectLlmError(
      buildProvider().chat(callerMessages, callerSettings),
      'LLM_CONTEXT_TOO_LONG',
    );
  });

  it('uses API version 2026-10-21, which rejects sampling parameters on every model', async () => {
    nock(BASE, { reqheaders: { 'anthropic-version': '2026-10-21' } })
      .post(MESSAGES_PATH)
      .reply(200, okReply);
    await buildProvider().chat(callerMessages, callerSettings);
  });

  it.each(['claude-sonnet-4-6', 'claude-haiku-4-5', 'claude-opus-5-5', 'claude-unreleased-x'])(
    'omits temperature for %s',
    async (model) => {
      const body = await sentBody(model, { temperature: 0.4 });
      expect(body).not.toHaveProperty('temperature');
    },
  );

  it('sends no tools when web search is off', async () => {
    const body = await sentBody('claude-opus-5-5');
    expect(body).not.toHaveProperty('tools');
  });

  it.each([
    ['claude-opus-5-5', 'web_search_20260209'],
    ['claude-sonnet-4-6', 'web_search_20260209'],
    ['claude-haiku-5-5', 'web_search_20250305'],
    ['claude-haiku-4-5', 'web_search_20250305'],
  ])('sends the web-search tool version %s accepts', async (model, type) => {
    const body = await sentBody(model, { webSearch: true });
    expect(body.tools).toEqual([{ type, name: 'web_search' }]);
  });

  it.each(['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-fable-5-2'])(
    'gives %s, which thinks by default, room to think and low effort',
    async (model) => {
      const body = await sentBody(model);
      expect(body.max_tokens).toBe(16_000);
      expect(body.output_config).toEqual({ effort: 'low' });
    },
  );

  it.each(['claude-sonnet-4-6', 'claude-haiku-4-5', 'claude-opus-4-8', 'claude-unreleased-x'])(
    'keeps the 4096-token budget and no effort for %s',
    async (model) => {
      const body = await sentBody(model);
      expect(body.max_tokens).toBe(4096);
      expect(body).not.toHaveProperty('output_config');
    },
  );

  it('resumes a turn paused during web search with the paused content', async () => {
    const searching = [
      { type: 'text', text: 'Searching. ' },
      { type: 'server_tool_use', id: 'srvtoolu_1', name: 'web_search', input: { query: 'q' } },
    ];
    const bodies: SentBody[] = [];
    const capture = (body: SentBody): boolean => {
      bodies.push(body);
      return true;
    };
    nock(BASE)
      .post(MESSAGES_PATH, capture)
      .reply(200, {
        ...okReply,
        content: searching,
        stop_reason: 'pause_turn',
        usage: { input_tokens: 10, output_tokens: 3 },
      });
    nock(BASE)
      .post(MESSAGES_PATH, capture)
      .reply(200, {
        ...okReply,
        content: [{ type: 'text', text: 'Found it.' }],
        usage: { input_tokens: 20, output_tokens: 4 },
      });

    const result = await buildProvider().chat(
      callerMessages,
      settings({ provider: 'anthropic', model: 'claude-opus-5-5', webSearch: true }),
    );
    expect(result).toEqual({
      content: 'Searching. Found it.',
      usage: { inputTokens: 30, outputTokens: 7 },
    });
    expect(bodies).toHaveLength(2);
    expect(bodies[1]?.messages).toEqual([
      ...callerMessages,
      { role: 'assistant', content: searching },
    ]);
  });

  it('stops resuming after two continuations and reports an empty reply', async () => {
    let requests = 0;
    nock(BASE)
      .post(MESSAGES_PATH)
      .times(3)
      .reply(200, () => {
        requests += 1;
        return {
          ...okReply,
          content: [
            { type: 'server_tool_use', id: `srvtoolu_${requests}`, name: 'web_search', input: {} },
          ],
          stop_reason: 'pause_turn',
        };
      });
    await expectLlmError(
      buildProvider().chat(
        callerMessages,
        settings({ provider: 'anthropic', model: 'claude-opus-5-5', webSearch: true }),
      ),
      'LLM_EMPTY_RESPONSE',
    );
    expect(requests).toBe(3);
  });

  it('reports a reply that thinking used up as an empty response', async () => {
    nock(BASE)
      .post(MESSAGES_PATH)
      .reply(200, {
        ...okReply,
        content: [{ type: 'thinking', thinking: '', signature: 'sig' }],
        stop_reason: 'max_tokens',
      });
    const err = await expectLlmError(
      buildProvider().chat(
        callerMessages,
        settings({ provider: 'anthropic', model: 'claude-opus-5-5' }),
      ),
      'LLM_EMPTY_RESPONSE',
    );
    expect(err.messageKey).toBe('errors:llm.empty_response');
  });
});
