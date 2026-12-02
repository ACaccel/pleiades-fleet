import { describe, expect, it } from 'vitest';

import { MemberPunishments } from '../../../../src/application/moderation-vote/member-punishments';

describe('MemberPunishments', () => {
  const build = () => {
    let now = 1_000;
    const index = new MemberPunishments(() => now);
    return { index, advance: (ms: number) => (now += ms) };
  };

  it('scopes punishments to their guild and member', () => {
    const { index } = build();
    index.add({ guildId: 'g1', userId: 'u1', mode: 'message_ban', until: 2_000 });
    expect(index.messagesBlocked('g1', 'u1')).toBe(true);
    expect(index.messagesBlocked('g2', 'u1')).toBe(false);
    expect(index.messagesBlocked('g1', 'u2')).toBe(false);
  });

  it('keeps the later end of each kind when punishments overlap', () => {
    const { index, advance } = build();
    index.add({ guildId: 'g1', userId: 'u1', mode: 'message_ban', until: 2_000 });
    index.add({ guildId: 'g1', userId: 'u1', mode: 'timeout', until: 3_000 });
    expect(index.restrictedUntil('g1', 'u1')).toBe(3_000);
    advance(1_000);
    expect(index.messagesBlocked('g1', 'u1')).toBe(false);
    expect(index.restrictedUntil('g1', 'u1')).toBe(3_000);
  });

  it('ignores expired punishments and prunes them', () => {
    const { index, advance } = build();
    index.add({ guildId: 'g1', userId: 'u0', mode: 'timeout', until: 1_000 });
    expect(index.isEmpty()).toBe(true);
    index.add({ guildId: 'g1', userId: 'u1', mode: 'timeout', until: 1_500 });
    advance(500);
    index.add({ guildId: 'g1', userId: 'u2', mode: 'timeout', until: 3_000 });
    expect(index.restrictedUntil('g1', 'u1')).toBeUndefined();
    advance(2_000);
    expect(index.restrictedUntil('g1', 'u2')).toBeUndefined();
    expect(index.isEmpty()).toBe(true);
  });
});
