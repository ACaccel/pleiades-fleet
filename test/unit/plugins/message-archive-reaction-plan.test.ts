import { describe, expect, it, vi } from 'vitest';
import { ARCHIVE_LIMITS } from '../../../src/core/archive/limits';
import type { ArchiveMessage } from '../../../src/core/archive/types';
import {
  expectedMembers,
  reactionKinds,
  reactionStreams,
  targetedReactions,
} from '../../../src/plugins/message-backup/runtime/reaction-plan';
import { rawReactions } from '../../../src/plugins/message-backup/runtime/reaction-scope';
import { ReactionChunkStager } from '../../../src/plugins/message-backup/runtime/reaction-stager';
import type { ArchiveGuildState } from '../../../src/plugins/message-backup/runtime/worker-context';

const raw = {
  id: '1',
  reactions: [
    { emoji: { name: 'a' }, count: 2, count_details: { normal: 2, burst: 0 } },
    { emoji: { name: 'b', id: '9' }, count: 1 },
    { emoji: {}, count: 4 },
  ],
};

describe('reaction refresh plan', () => {
  it('targets every identifiable reaction by default', () => {
    const { reactions, removedKeys } = targetedReactions(raw, { kind: 'all' });
    expect(reactions.map((reaction) => reaction.key)).toEqual(rawReactions(raw).map((r) => r.key));
    expect(reactions).toHaveLength(2);
    expect(removedKeys).toEqual([]);
  });

  it('targets a partial scope and names the reactions the message lost', () => {
    const [first] = rawReactions(raw);
    const scope = { kind: 'some', keys: [first!.key, 'gone'], staleMark: 1 } as const;
    const { reactions, removedKeys } = targetedReactions(raw, scope);
    expect(reactions.map((reaction) => reaction.key)).toEqual([first!.key]);
    expect(removedKeys).toEqual(['gone']);
  });

  it('sums the expected members only when every reaction has a count', () => {
    expect(expectedMembers(rawReactions(raw))).toBe(3);
    expect(expectedMembers([{ key: 'k', emoji: { name: 'x' } }])).toBeUndefined();
    expect(expectedMembers([])).toBe(0);
  });

  it('reads both kinds unless a typed partial refresh has the other list complete', () => {
    expect(reactionKinds({ kind: 'all' }, undefined)('k')).toEqual(['normal', 'burst']);
    const scope = { kind: 'some', keys: ['k'], type: 1, staleMark: 1 } as const;
    expect(reactionKinds(scope, null)('k')).toEqual(['normal', 'burst']);
    const stored = {
      reactionGenerations: { 'k:0': { complete: true } },
    } as unknown as ArchiveMessage;
    expect(reactionKinds(scope, stored)('k')).toEqual(['burst']);
  });

  it('builds one stream per reaction and proves empty kinds only while fresh', () => {
    const reactions = rawReactions(raw);
    const fresh = vi.fn(() => true);
    const { streams, keyOf } = reactionStreams(reactions, () => ['normal', 'burst'], fresh);
    expect(streams).toEqual([
      { emoji: 'a', kinds: ['normal', 'burst'], emptyKinds: ['burst'] },
      { emoji: 'b:9', kinds: ['normal', 'burst'], emptyKinds: [] },
    ]);
    expect(fresh).toHaveBeenCalledTimes(2);
    expect(keyOf('b:9')).toBe(reactions[1]!.key);
    expect(() => keyOf('missing')).toThrow(TypeError);
    const stale = reactionStreams(
      reactions,
      () => ['normal'],
      () => false,
    );
    expect(stale.streams[0]).toEqual({ emoji: 'a', kinds: ['normal'] });
  });
});

describe('ReactionChunkStager', () => {
  const setup = () => {
    const stageReactions = vi.fn(async () => undefined);
    const withReservation = vi.fn((_bytes: number, _bulk: boolean, run: () => unknown) => run());
    const state = {
      repos: { reactions: { stageReactions } },
      storage: { withReservation },
      writer: { run: (operation: () => unknown) => operation() },
    } as unknown as ArchiveGuildState;
    const onActivity = vi.fn();
    const stager = new ReactionChunkStager({
      state,
      messageId: 'm',
      channelId: 'c',
      generation: 'g',
      keyOf: (emoji) => `key-${emoji}`,
      onActivity,
    });
    return { stager, stageReactions, withReservation, onActivity };
  };

  it('stages pages until a flush writes them as one batch', async () => {
    const f = setup();
    await f.stager.stage({ emoji: 'a', kind: 'normal', page: 0, userIds: ['1', '2'] });
    await f.stager.stage({ emoji: 'a', kind: 'burst', page: 0, userIds: ['3'] });
    expect(f.stageReactions).not.toHaveBeenCalled();
    expect(f.onActivity).toHaveBeenLastCalledWith({ reactionUsers: 3, reactionPages: 2 });
    await f.stager.flush();
    expect(f.stageReactions).toHaveBeenCalledTimes(1);
    expect(f.stageReactions.mock.calls[0]).toEqual([
      [
        expect.objectContaining({ emojiKey: 'key-a', type: 0, chunk: 0, generation: 'g' }),
        expect.objectContaining({ emojiKey: 'key-a', type: 1, chunk: 0, userIds: ['3'] }),
      ],
    ]);
    expect(f.withReservation.mock.calls.some(([bytes]) => bytes === 2 * (72 + 512) + 4096)).toBe(
      true,
    );
    await f.stager.flush();
    expect(f.stageReactions).toHaveBeenCalledTimes(1);
  });

  it('writes a batch once it reaches the document limit', async () => {
    const f = setup();
    for (let page = 0; page < ARCHIVE_LIMITS.batchDocuments; page += 1)
      await f.stager.stage({ emoji: 'a', kind: 'normal', page, userIds: [] });
    expect(f.stageReactions).toHaveBeenCalledTimes(1);
  });

  it('reports each list with its staged chunk count', async () => {
    const f = setup();
    await f.stager.stage({ emoji: 'a', kind: 'normal', page: 0, userIds: [] });
    await f.stager.stage({ emoji: 'a', kind: 'normal', page: 1, userIds: [] });
    expect(
      f.stager.published([
        { emoji: 'a', kind: 'normal' },
        { emoji: 'a', kind: 'burst' },
      ]),
    ).toEqual([
      { key: 'key-a:0', chunks: 2 },
      { key: 'key-a:1', chunks: 0 },
    ]);
  });
});
