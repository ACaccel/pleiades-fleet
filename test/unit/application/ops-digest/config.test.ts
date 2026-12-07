/** The `ops_digest` block: defaults, accepted values and rejections. */
import { describe, expect, it } from 'vitest';

import { parseOpsDigestConfig } from '../../../../src/application/ops-digest';

const base = { guildId: '100000000000000042', channelId: '200000000000000042' };

describe('parseOpsDigestConfig', () => {
  it('fills the defaults', () => {
    expect(parseOpsDigestConfig(base)).toEqual({
      ...base,
      enabled: true,
      time: '09:00',
      weeklyOn: 'monday',
    });
  });

  it('is undefined when the block is absent', () => {
    expect(parseOpsDigestConfig(undefined)).toBeUndefined();
  });

  it('accepts a time, zone and weekday', () => {
    expect(
      parseOpsDigestConfig({ ...base, time: '23:59', timeZone: 'UTC', weeklyOn: 'sunday' }),
    ).toMatchObject({ time: '23:59', timeZone: 'UTC', weeklyOn: 'sunday' });
  });

  it.each([
    ['a bad time', { ...base, time: '24:00' }],
    ['an unknown zone', { ...base, timeZone: 'Mars/Base' }],
    ['an unknown weekday', { ...base, weeklyOn: 'funday' }],
    ['a channel that is not an id', { ...base, channelId: 'ops' }],
    ['a missing guild', { channelId: base.channelId }],
    ['an unknown key', { ...base, extra: true }],
  ])('rejects %s', (_label, raw) => {
    expect(() => parseOpsDigestConfig(raw)).toThrow();
  });
});
