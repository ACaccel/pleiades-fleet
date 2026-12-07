import { describe, expect, it } from 'vitest';

import { usageKindOf } from '../../../../src/application/usage';

describe('usageKindOf', () => {
  it.each([
    ['cmd:/level detail', 'interaction'],
    ['ctx:Get avatar', 'interaction'],
    ['btn:giveaway', 'interaction'],
    ['select:help', 'interaction'],
    ['modal:announce', 'interaction'],
    ['auto_reply:dice', 'response'],
    ['preview:twitter', 'response'],
    ['gallery:open', 'response'],
    ['llm_chat:reply', 'response'],
    ['feed:post:bluesky', 'broadcast'],
    ['earthquake:alert', 'broadcast'],
    ['notify:relay', 'broadcast'],
    ['guild:messages', 'baseline'],
  ])('classifies %s as %s', (feature, kind) => {
    expect(usageKindOf(feature)).toBe(kind);
  });

  it('rejects an unknown family', () => {
    expect(() => usageKindOf('mystery:thing')).toThrow(TypeError);
    expect(() => usageKindOf('nocolon')).toThrow(TypeError);
  });
});
