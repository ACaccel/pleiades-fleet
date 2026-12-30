/**
 * Unit tests for {@link VideoRetryQueue}: a preview posted without its video
 * is probed again after each delay, the first attempt that finds the video
 * edits the reply, and the queue gives up after the last delay, when previews
 * are no longer wanted, when the reply is gone, or when it is stopped.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  VideoRetryQueue,
  type VideoRetryJob,
} from '../../../../src/plugins/social-link-preview/internal/video-retry';
import { err, ok, type Result } from '../../../../src/core/result';
import {
  createHostStats,
  invalidResponseError,
  type LinkPreviewFailure,
  type LinkPreviewProvider,
  type LinkPreviewResult,
} from '../../../../src/infra/link-preview';
import { spyLogger } from '../../../fixtures/runtime';

type BuildResult = Result<LinkPreviewResult | null, LinkPreviewFailure>;

const SOURCE = 'https://www.instagram.com/reel/abc/';
const DELAYS = [1000, 2000, 3000];

const imageOnly: BuildResult = ok({
  kind: 'rewritten-url',
  url: 'https://ig.example/reel/abc/?r=1',
  sourceUrl: SOURCE,
  videoExpected: true,
});
const withVideo = (retry: number): BuildResult =>
  ok({ kind: 'rewritten-url', url: `https://ig.example/reel/abc/?r=${retry}`, sourceUrl: SOURCE });

const setup = (answers: readonly BuildResult[], edit = vi.fn(async () => undefined)) => {
  const build = vi.fn<LinkPreviewProvider['build']>();
  for (const answer of answers) build.mockResolvedValueOnce(answer);
  build.mockResolvedValue(imageOnly);
  const provider: LinkPreviewProvider = { name: 'instagram', canHandle: () => true, build };
  const logger = spyLogger();
  const stillWanted = vi.fn(() => true);
  const job = {
    reply: { id: 'r1', edit },
    provider,
    url: new URL(SOURCE),
    stillWanted,
    logger,
  } as unknown as VideoRetryJob;
  const hostStats = createHostStats();
  const queue = new VideoRetryQueue({ timeoutMs: 500, hostStats, delaysMs: DELAYS });
  return { queue, job, build, edit, logger, stillWanted, hostStats };
};

describe('VideoRetryQueue', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('edits the reply to the proxy link of the first attempt that finds the video', async () => {
    const { queue, job, build, edit, logger, hostStats } = setup([imageOnly, withVideo(2)]);
    queue.schedule(job);

    await vi.advanceTimersByTimeAsync(999);
    expect(build).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(build).toHaveBeenLastCalledWith(job.url, {
      timeoutMs: 500,
      logger,
      retry: 1,
      hostStats,
    });
    expect(edit).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(2000);
    expect(build).toHaveBeenLastCalledWith(job.url, expect.objectContaining({ retry: 2 }));
    expect(edit).toHaveBeenCalledExactlyOnceWith({
      content: 'https://ig.example/reel/abc/?r=2',
      allowedMentions: { parse: [] },
    });
    expect(logger.info).toHaveBeenCalledExactlyOnceWith(
      { provider: 'instagram', url: SOURCE, attempt: 2 },
      'social-link-preview: video found on a later attempt; preview updated',
    );

    // The video was found, so the third attempt never runs.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(build).toHaveBeenCalledTimes(2);
  });

  it('gives up after three attempts and leaves the reply as posted', async () => {
    const failed: BuildResult = err(invalidResponseError('instagram'));
    const { queue, job, build, edit } = setup([imageOnly, ok(null), failed]);
    queue.schedule(job);

    await vi.advanceTimersByTimeAsync(60_000);

    expect(build).toHaveBeenCalledTimes(3);
    expect(edit).not.toHaveBeenCalled();
  });

  it('stops without probing once previews are no longer wanted', async () => {
    const { queue, job, build, stillWanted } = setup([]);
    stillWanted.mockReturnValue(false);
    queue.schedule(job);

    await vi.advanceTimersByTimeAsync(60_000);

    expect(stillWanted).toHaveBeenCalledOnce();
    expect(build).not.toHaveBeenCalled();
  });

  it('ends quietly when the reply was deleted', async () => {
    const edit = vi.fn(async () => {
      throw Object.assign(new Error('Unknown Message'), { code: 10008 });
    });
    const { queue, job, build, logger } = setup([withVideo(1)], edit);
    queue.schedule(job);

    await vi.advanceTimersByTimeAsync(60_000);

    expect(build).toHaveBeenCalledOnce();
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('logs any other edit failure and ends', async () => {
    const edit = vi.fn(async () => {
      throw new Error('Missing Permissions');
    });
    const { queue, job, build, logger } = setup([withVideo(1)], edit);
    queue.schedule(job);

    await vi.advanceTimersByTimeAsync(60_000);

    expect(build).toHaveBeenCalledOnce();
    expect(logger.error).toHaveBeenCalledOnce();
  });

  it('drops pending attempts when stopped', async () => {
    const { queue, job, build } = setup([]);
    queue.schedule(job);
    queue.stop();

    await vi.advanceTimersByTimeAsync(60_000);

    expect(build).not.toHaveBeenCalled();
  });

  it('leaves previews beyond the pending cap unretried', async () => {
    const { queue, job, build } = setup([]);
    for (let i = 0; i < 150; i += 1) queue.schedule(job);

    await vi.advanceTimersByTimeAsync(1000);

    expect(build).toHaveBeenCalledTimes(100);
    queue.stop();
  });
});
