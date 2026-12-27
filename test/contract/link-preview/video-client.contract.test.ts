import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import nock from 'nock';
import { Readable } from 'node:stream';

import { downloadPreviewVideo } from '../../../src/infra/link-preview';
import { createPublicAddressLookup } from '../../../src/infra/http';

const HOST = 'https://media.example.com';
const PATH = '/clip';
const VIDEO = Buffer.from('synthetic video bytes');

describe('bounded preview video download', () => {
  beforeAll(() => {
    if (!nock.isActive()) nock.activate();
    nock.disableNetConnect();
  });
  afterEach(() => {
    expect(nock.pendingMocks()).toEqual([]);
    nock.cleanAll();
  });
  afterAll(() => {
    nock.enableNetConnect();
    nock.restore();
  });

  it.each([
    ['video/mp4', 'facebook.mp4'],
    ['video/quicktime; charset=binary', 'facebook.mov'],
  ])('downloads %s with a compatible extension', async (type, name) => {
    nock(HOST).get(PATH).reply(200, VIDEO, { 'Content-Type': type });
    expect(await downloadPreviewVideo(HOST + PATH, 100, 1000)).toEqual({ data: VIDEO, name });
  });

  it.each(['text/html', 'application/octet-stream', 'video/webm'])('rejects %s', async (type) => {
    nock(HOST).get(PATH).reply(200, VIDEO, { 'Content-Type': type });
    expect(await downloadPreviewVideo(HOST + PATH, 100, 1000)).toBeNull();
  });

  it('rejects an oversized content length before buffering', async () => {
    nock(HOST)
      .get(PATH)
      .reply(200, VIDEO, { 'Content-Type': 'video/mp4', 'Content-Length': '200' });
    expect(await downloadPreviewVideo(HOST + PATH, 100, 1000)).toBeNull();
  });

  it('enforces the byte limit without a content length', async () => {
    nock(HOST).get(PATH).reply(200, VIDEO, { 'Content-Type': 'video/mp4' });
    expect(await downloadPreviewVideo(HOST + PATH, 5, 1000)).toBeNull();
  });

  it('bounds a body that stalls after its headers with the total deadline', async () => {
    // A body that never ends: the deadline, not the server, ends the read.
    // (A delayed nock reply cannot stand in here: aborting it trips an
    // assertion in undici under nock's emulated socket.)
    nock(HOST)
      .get(PATH)
      .reply(200, () => new Readable({ read: () => undefined }), { 'Content-Type': 'video/mp4' });
    expect(await downloadPreviewVideo(HOST + PATH, 100, 50)).toBeNull();
  });

  it('follows a public HTTPS redirect', async () => {
    nock(HOST).get(PATH).reply(302, '', { Location: 'https://cdn.example.com/video.mp4' });
    nock('https://cdn.example.com')
      .get('/video.mp4')
      .reply(200, VIDEO, { 'Content-Type': 'video/mp4' });
    expect(await downloadPreviewVideo(HOST + PATH, 100, 1000)).toEqual({
      data: VIDEO,
      name: 'facebook.mp4',
    });
  });

  it.each([
    'https://127.0.0.1/private',
    'http://cdn.example.com/clip',
    'https://user:pass@cdn.example.com/clip',
  ])('rejects unsafe redirect %s', async (target) => {
    nock(HOST).get(PATH).reply(302, '', { Location: target });
    expect(await downloadPreviewVideo(HOST + PATH, 100, 1000)).toBeNull();
  });

  it.each([
    'https://127.0.0.1/x',
    'https://[::1]/x',
    'http://media.example.com/x',
    'https://user:pass@media.example.com/x',
    'https://media.example.com:444/x',
    'invalid',
  ])('rejects unsafe initial URL %s without a request', async (url) => {
    expect(await downloadPreviewVideo(url, 100, 1000)).toBeNull();
  });

  it('falls back immediately when both global download slots are occupied', async () => {
    nock(HOST).get('/one').delay(60).reply(200, VIDEO, { 'Content-Type': 'video/mp4' });
    nock(HOST).get('/two').delay(60).reply(200, VIDEO, { 'Content-Type': 'video/mp4' });
    const one = downloadPreviewVideo(HOST + '/one', 100, 1000);
    const two = downloadPreviewVideo(HOST + '/two', 100, 1000);
    expect(await downloadPreviewVideo(HOST + '/three', 100, 1000)).toBeNull();
    expect(await Promise.all([one, two])).toEqual([
      { data: VIDEO, name: 'facebook.mp4' },
      { data: VIDEO, name: 'facebook.mp4' },
    ]);
    nock(HOST).get('/four').reply(200, VIDEO, { 'Content-Type': 'video/mp4' });
    expect(await downloadPreviewVideo(HOST + '/four', 100, 1000)).not.toBeNull();
  });

  it('reports why a download yielded no video', async () => {
    const reasonOf = async (url: string, maxBytes: number): Promise<string[]> => {
      const reasons: string[] = [];
      expect(
        await downloadPreviewVideo(url, maxBytes, 1000, (reason) => reasons.push(reason)),
      ).toBeNull();
      return reasons;
    };
    nock(HOST).get('/html').reply(200, VIDEO, { 'Content-Type': 'text/html' });
    nock(HOST).get('/big').reply(200, VIDEO, { 'Content-Type': 'video/mp4' });
    nock(HOST).get('/gone').reply(403, '');
    nock(HOST).get('/empty').reply(200, '', { 'Content-Type': 'video/mp4' });

    expect(await reasonOf(HOST + '/html', 100)).toEqual(['unsupported-type']);
    expect(await reasonOf(HOST + '/big', 5)).toEqual(['ERR_BODY_TOO_LARGE']);
    expect(await reasonOf(HOST + '/gone', 100)).toEqual(['ERR_HTTP_STATUS']);
    expect(await reasonOf(HOST + '/empty', 100)).toEqual(['empty']);
    expect(await reasonOf('http://media.example.com/x', 100)).toEqual(['invalid-url']);
    expect(await reasonOf(HOST + '/x', 0)).toEqual(['invalid-limits']);
  });

  it('reports a saturated downloader as busy and stays silent on success', async () => {
    nock(HOST).get('/one').delay(60).reply(200, VIDEO, { 'Content-Type': 'video/mp4' });
    nock(HOST).get('/two').delay(60).reply(200, VIDEO, { 'Content-Type': 'video/mp4' });
    const reasons: string[] = [];
    const report = (reason: string): void => void reasons.push(reason);
    const one = downloadPreviewVideo(HOST + '/one', 100, 1000, report);
    const two = downloadPreviewVideo(HOST + '/two', 100, 1000, report);
    expect(await downloadPreviewVideo(HOST + '/three', 100, 1000, report)).toBeNull();
    await Promise.all([one, two]);
    expect(reasons).toEqual(['busy']);
  });

  it('blocks private DNS answers at the socket lookup boundary', async () => {
    const lookup = createPublicAddressLookup({
      resolve4: async () => ['127.0.0.1'],
      resolve6: async () => ['::1'],
    });
    const error = await new Promise<Error | null>((resolve) => {
      lookup('cdn.example.com', { family: 0, all: true }, (failure) => resolve(failure));
    });
    expect(error?.message).toBe('Unsafe address');
  });
});
