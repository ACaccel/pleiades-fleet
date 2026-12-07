import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  STATUS_MARKS,
  applicationEmojiStore,
  drawStatusMark,
  resetStatusMarks,
  statusEmojiName,
  statusMark,
  syncStatusMarks,
  type StatusEmojiStore,
} from '../../../../src/infra/discord/status-marks';
import { spyLogger } from '../../../fixtures/runtime';

afterEach(() => resetStatusMarks());

const fakeStore = (
  initial: { id: string; name: string | null }[],
  overrides: Partial<StatusEmojiStore> = {},
) => {
  let next = 100;
  const defaults = {
    list: vi.fn(async () => initial),
    create: vi.fn(async (name: string) => ({ id: String(next++), name })),
    delete: vi.fn(async (_id: string) => undefined),
  };
  return { ...defaults, ...overrides } as typeof defaults;
};

const pngSize = (image: Buffer): { width: number; height: number } => ({
  width: image.readUInt32BE(16),
  height: image.readUInt32BE(20),
});

describe('status marks', () => {
  it('falls back to Unicode circles before a sync', () => {
    expect(STATUS_MARKS.map(statusMark)).toEqual(['🟢', '🟡', '🔴', '🔵', '⚪']);
  });

  it('draws a distinct 128 x 128 PNG for every mark', () => {
    const images = STATUS_MARKS.map(drawStatusMark);
    for (const image of images) {
      expect(image.subarray(1, 4).toString('latin1')).toBe('PNG');
      expect(pngSize(image)).toEqual({ width: 128, height: 128 });
    }
    expect(new Set(images.map((image) => image.toString('base64'))).size).toBe(images.length);
  });

  it('uploads missing marks, reuses current ones and deletes older versions', async () => {
    const store = fakeStore([
      { id: '1', name: statusEmojiName('ok') },
      { id: '2', name: 'status_ok_v0' },
      { id: '3', name: 'party_parrot' },
      { id: '4', name: null },
    ]);
    await syncStatusMarks(store, spyLogger());

    expect(store.delete).toHaveBeenCalledExactlyOnceWith('2');
    expect(store.create.mock.calls.map(([name]) => name)).toEqual(
      ['warning', 'failed', 'running', 'off'].map((mark) => `status_${mark}_v1`),
    );
    expect(statusMark('ok')).toBe('<:status_ok_v1:1>');
    expect(statusMark('off')).toBe('<:status_off_v1:103>');
  });

  it('keeps every Unicode mark when the emoji cannot be listed', async () => {
    const logger = spyLogger();
    const store = fakeStore([], {
      list: vi.fn(async () => {
        throw new Error('Missing Access');
      }),
    });
    await syncStatusMarks(store, logger);

    expect(store.create).not.toHaveBeenCalled();
    expect(statusMark('ok')).toBe('🟢');
    expect(logger.warn).toHaveBeenCalledOnce();
  });

  it('keeps a Unicode mark only for the emoji that failed to upload', async () => {
    const logger = spyLogger();
    const store = fakeStore([], {
      create: vi.fn(async (name: string) => {
        if (name === statusEmojiName('failed')) throw new Error('Maximum emoji reached');
        return { id: '9', name };
      }),
      delete: vi.fn(async () => {
        throw new Error('unused');
      }),
    });
    await syncStatusMarks(store, logger);

    expect(statusMark('failed')).toBe('🔴');
    expect(statusMark('warning')).toBe('<:status_warning_v1:9>');
    expect(logger.warn).toHaveBeenCalledOnce();
  });

  it('still syncs when an outdated emoji cannot be deleted', async () => {
    const logger = spyLogger();
    const store = fakeStore([{ id: '2', name: 'status_ok_v0' }], {
      delete: vi.fn(async () => {
        throw new Error('Unknown Emoji');
      }),
    });
    await syncStatusMarks(store, logger);

    expect(statusMark('ok')).toBe('<:status_ok_v1:100>');
    expect(logger.warn).toHaveBeenCalledOnce();
  });

  it('maps the store onto the client application emoji manager', async () => {
    const emojis = {
      fetch: vi.fn(async () => new Map([['1', { id: '1', name: 'status_ok_v1' }]])),
      create: vi.fn(async (options: { name: string }) => ({ id: '2', name: options.name })),
      delete: vi.fn(async () => undefined),
    };
    const store = applicationEmojiStore({ application: { emojis } } as never);
    const image = Buffer.from('png');

    expect(await store.list()).toEqual([{ id: '1', name: 'status_ok_v1' }]);
    expect(await store.create('status_off_v1', image)).toEqual({ id: '2', name: 'status_off_v1' });
    expect(emojis.create).toHaveBeenCalledWith({ name: 'status_off_v1', attachment: image });
    await store.delete('1');
    expect(emojis.delete).toHaveBeenCalledWith('1');
  });
});
