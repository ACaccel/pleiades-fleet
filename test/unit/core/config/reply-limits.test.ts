import { describe, expect, it } from 'vitest';

import { parseReplyLimits } from '../../../../src/core/config/reply-limits';
import { parseAutoReplyConfig } from '../../../../src/plugins/auto-reply/config';

describe('parseReplyLimits', () => {
  it.each([
    undefined,
    null,
    {},
    { auto_reply: {} },
    { auto_reply: { globalLuckyProbability: 0.1 } },
  ])('defaults to 50 per member and 1000 per guild for %j', (config) => {
    expect(parseReplyLimits(config)).toEqual({
      maxRepliesPerMember: 50,
      maxRepliesPerGuild: 1000,
    });
  });

  it('reads configured caps and ignores the rest of the bot config', () => {
    expect(
      parseReplyLimits({
        admin: ['1'],
        auto_reply: { maxRepliesPerMember: 5, maxRepliesPerGuild: 20, globalLuckyProbability: 0.1 },
      }),
    ).toEqual({ maxRepliesPerMember: 5, maxRepliesPerGuild: 20 });
  });

  it.each([
    { maxRepliesPerMember: 0 },
    { maxRepliesPerGuild: -1 },
    { maxRepliesPerMember: 1.5 },
    { maxRepliesPerGuild: '10' },
  ])('throws on a malformed cap %j instead of lifting it', (block) => {
    expect(() => parseReplyLimits({ auto_reply: block })).toThrow();
  });
});

describe('auto_reply plugin config with reply caps', () => {
  it('accepts the cap keys alongside its own', () => {
    expect(
      parseAutoReplyConfig({
        globalLuckyProbability: 0.1,
        maxRepliesPerMember: 7,
        maxRepliesPerGuild: 70,
      }),
    ).toMatchObject({ maxRepliesPerMember: 7, maxRepliesPerGuild: 70 });
  });

  it('defaults the caps and still rejects unknown keys', () => {
    expect(parseAutoReplyConfig(undefined)).toMatchObject({
      maxRepliesPerMember: 50,
      maxRepliesPerGuild: 1000,
    });
    expect(() => parseAutoReplyConfig({ nope: 1 })).toThrow();
  });
});
