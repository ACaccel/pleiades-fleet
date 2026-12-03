/**
 * Unit tests for the link-preview error translator: the status/transport
 * classifier and the two public constructors.
 */
import { describe, expect, it } from 'vitest';

import { LinkPreviewError } from '../../../../src/core/errors';
import { HttpError } from '../../../../src/infra/http';
import {
  translateLinkPreviewError,
  invalidResponseError,
} from '../../../../src/infra/link-preview';
import { __test } from '../../../../src/infra/link-preview/error-translator';

describe('error-translator codeFor', () => {
  it.each([
    'ETIMEDOUT', // the client's total deadline, or a socket timeout
    'ETIMEOUT', // c-ares's spelling, from the bounded DNS lookup
    'UND_ERR_CONNECT_TIMEOUT',
    'UND_ERR_HEADERS_TIMEOUT',
    'UND_ERR_BODY_TIMEOUT',
  ])('classifies the transport timeout %s', (transportCode) => {
    expect(__test.codeFor({ status: undefined, transportCode })).toBe('LINK_PREVIEW_TIMEOUT');
  });

  it('does not treat a cancellation as a timeout', () => {
    expect(__test.codeFor({ status: undefined, transportCode: 'ERR_CANCELED' })).toBe(
      'LINK_PREVIEW_FETCH_FAILED',
    );
  });

  it('classifies HTTP statuses', () => {
    expect(__test.codeFor({ status: 429, transportCode: undefined })).toBe(
      'LINK_PREVIEW_RATE_LIMITED',
    );
    expect(__test.codeFor({ status: 502, transportCode: undefined })).toBe(
      'LINK_PREVIEW_UPSTREAM_5XX',
    );
    expect(__test.codeFor({ status: 404, transportCode: undefined })).toBe(
      'LINK_PREVIEW_FETCH_FAILED',
    );
  });

  it('falls back to FETCH_FAILED for an unrecognised shape', () => {
    expect(__test.codeFor({ status: undefined, transportCode: undefined })).toBe(
      'LINK_PREVIEW_FETCH_FAILED',
    );
  });
});

describe('translateLinkPreviewError', () => {
  it('builds a LinkPreviewError with provider + status params and preserves cause', () => {
    const cause = new HttpError('boom', { code: 'ERR_HTTP_STATUS', status: 500 });
    const e = translateLinkPreviewError('bahamut', cause);
    expect(e).toBeInstanceOf(LinkPreviewError);
    expect(e.code).toBe('LINK_PREVIEW_UPSTREAM_5XX');
    expect(e.messageKey).toBe('errors:link_preview.upstream_failure');
    expect(e.messageParams).toEqual({ provider: 'bahamut', status: '500' });
    expect(e.cause).toBe(cause);
  });

  it('uses the transport code as the status label when no HTTP status exists', () => {
    const e = translateLinkPreviewError('bahamut', { code: 'ENOTFOUND' });
    expect(e.messageParams?.status).toBe('ENOTFOUND');
  });

  it('falls back to a "network" status label when nothing identifies the failure', () => {
    const e = translateLinkPreviewError('bahamut', new Error('opaque'));
    expect(e.messageParams?.status).toBe('network');
  });
});

describe('invalidResponseError', () => {
  it('produces an INVALID_RESPONSE error tagged with the provider', () => {
    const e = invalidResponseError('bahamut');
    expect(e.code).toBe('LINK_PREVIEW_INVALID_RESPONSE');
    expect(e.messageKey).toBe('errors:link_preview.invalid_response');
    expect(e.messageParams).toEqual({ provider: 'bahamut', status: 'invalid_response' });
  });
});
