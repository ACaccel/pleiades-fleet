import { describe, expect, it, vi } from 'vitest';
import { HttpError } from '../../../../src/infra/http';
import {
  downloadDiscordImage,
  isDiscordCdnUrl,
  sniffImageType,
} from '../../../../src/infra/discord/image-download';

const PNG = Buffer.from('89504e470d0a1a0a0000', 'hex');
const URL = 'https://cdn.discordapp.com/attachments/1/2/a.png?ex=1&is=2&hm=3';

describe('sniffImageType', () => {
  it.each([
    [PNG, 'image/png'],
    [Buffer.from([0xff, 0xd8, 0xff, 0xe0]), 'image/jpeg'],
    [Buffer.from('GIF89a....', 'latin1'), 'image/gif'],
    [Buffer.from('RIFF\0\0\0\0WEBPVP8 ', 'latin1'), 'image/webp'],
    [Buffer.from('<svg xmlns="..."/>'), undefined],
    [Buffer.alloc(0), undefined],
  ])('identifies %#', (bytes, type) => {
    expect(sniffImageType(bytes)).toBe(type);
  });
});

describe('downloadDiscordImage', () => {
  it('accepts only HTTPS Discord CDN URLs without fetching anything else', async () => {
    const fetchBytes = vi.fn(async () => PNG);
    expect(isDiscordCdnUrl('http://cdn.discordapp.com/a.png')).toBe(false);
    expect(await downloadDiscordImage('https://example.com/a.png', 100, fetchBytes)).toEqual({
      ok: false,
      reason: 'unsupported',
    });
    expect(fetchBytes).not.toHaveBeenCalled();
  });

  it('returns verified bytes with the sniffed type, whatever the upload claimed', async () => {
    const fetchBytes = vi.fn(async () => PNG);
    expect(await downloadDiscordImage(URL, 100, fetchBytes)).toEqual({
      ok: true,
      bytes: PNG,
      contentType: 'image/png',
    });
    expect(fetchBytes).toHaveBeenCalledWith(URL, 100);
  });

  it('refuses non-image bytes, oversized bodies and failed downloads', async () => {
    expect(await downloadDiscordImage(URL, 100, async () => Buffer.from('<html>'))).toEqual({
      ok: false,
      reason: 'unsupported',
    });
    expect(await downloadDiscordImage(URL, 4, async () => PNG)).toEqual({
      ok: false,
      reason: 'too_large',
    });
    const capped = new HttpError('Response body exceeds 4 bytes', { code: 'ERR_BODY_TOO_LARGE' });
    expect(
      await downloadDiscordImage(URL, 4, async () => {
        throw capped;
      }),
    ).toEqual({ ok: false, reason: 'too_large' });
    expect(
      await downloadDiscordImage(URL, 4, async () => {
        throw new Error('ECONNRESET');
      }),
    ).toEqual({ ok: false, reason: 'failed' });
  });
});
