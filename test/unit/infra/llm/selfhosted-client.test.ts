/**
 * Unit tests for {@link SelfHostedLlmClient}. The shared HTTP client's
 * `fetchJson` is mocked so the tests drive the request/response and
 * failure-mapping logic without a network.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { SelfHostedLlmClient } from '../../../../src/infra/llm';
import { HttpError, fetchJson } from '../../../../src/infra/http';
import type * as Http from '../../../../src/infra/http';
import { isErr, isOk } from '../../../../src/core/result';

vi.mock('../../../../src/infra/http', async (importOriginal) => ({
  ...(await importOriginal<typeof Http>()),
  fetchJson: vi.fn(),
}));

const ENDPOINT = 'https://host.invalid/chat';
const TIMEOUT_MS = 5000;
const post = vi.mocked(fetchJson);

const makeClient = (): SelfHostedLlmClient =>
  new SelfHostedLlmClient({ endpoint: ENDPOINT, timeoutMs: TIMEOUT_MS });

const answer = (body: unknown): void => {
  post.mockResolvedValue({ status: 200, headers: new Headers(), url: ENDPOINT, body });
};

beforeEach(() => {
  post.mockReset();
});

describe('SelfHostedLlmClient.reply', () => {
  it('posts the transcript as a single user message and returns the response (happy path)', async () => {
    answer({ status: 'success', response: '很好啊 你賺了100萬' });
    const result = await makeClient().reply('transcript-text');

    expect(isOk(result)).toBe(true);
    if (isOk(result)) expect(result.value).toBe('很好啊 你賺了100萬');
    expect(post).toHaveBeenCalledWith(ENDPOINT, {
      method: 'POST',
      json: { messages: [{ role: 'user', content: 'transcript-text' }] },
      timeoutMs: TIMEOUT_MS,
    });
  });

  it('returns EXTERNAL_SERVICE_FAILURE when status is not "success"', async () => {
    answer({ status: 'error', response: '' });
    const result = await makeClient().reply('t');

    expect(isErr(result)).toBe(true);
    if (isErr(result)) expect(result.error.code).toBe('EXTERNAL_SERVICE_FAILURE');
  });

  it('returns INVALID_RESPONSE when the body shape is wrong', async () => {
    answer({ status: 'success' }); // missing `response`
    const result = await makeClient().reply('t');

    expect(isErr(result)).toBe(true);
    if (isErr(result)) expect(result.error.code).toBe('INVALID_RESPONSE');
  });

  it('maps the client deadline (ETIMEDOUT) to TIMEOUT', async () => {
    post.mockRejectedValue(new HttpError('timed out after 5000 ms', { code: 'ETIMEDOUT' }));
    const result = await makeClient().reply('t');

    expect(isErr(result)).toBe(true);
    if (isErr(result)) expect(result.error.code).toBe('TIMEOUT');
  });

  it('maps an HTTP 500 to EXTERNAL_SERVICE_FAILURE and preserves operation + cause', async () => {
    const cause = new HttpError('Server Error', { code: 'ERR_HTTP_STATUS', status: 500 });
    post.mockRejectedValue(cause);
    const result = await makeClient().reply('t');

    expect(isErr(result)).toBe(true);
    if (isErr(result)) {
      expect(result.error.code).toBe('EXTERNAL_SERVICE_FAILURE');
      expect(result.error.messageParams).toMatchObject({ status: '500' });
      expect(result.error.context.operation).toBe('SelfHostedLlmClient.reply');
      expect(result.error.cause).toBe(cause);
    }
  });

  it('maps an HTTP 429 to RATE_LIMITED', async () => {
    post.mockRejectedValue(
      new HttpError('Too Many Requests', { code: 'ERR_HTTP_STATUS', status: 429 }),
    );
    const result = await makeClient().reply('t');

    expect(isErr(result)).toBe(true);
    if (isErr(result)) expect(result.error.code).toBe('RATE_LIMITED');
  });

  it('labels a transport failure without a status as "network"', async () => {
    post.mockRejectedValue(new Error('opaque'));
    const result = await makeClient().reply('t');

    expect(isErr(result)).toBe(true);
    if (isErr(result)) expect(result.error.messageParams).toMatchObject({ status: 'network' });
  });
});
