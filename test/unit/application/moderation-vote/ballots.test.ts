/**
 * Judgement recounts: voters are fetched fresh in batches of at most 100,
 * a voter the guild no longer has counts as having left, and a batch the
 * gateway refuses falls back to one fetch per voter.
 */
import { describe, expect, it, vi } from 'vitest';

import { countValidBallots } from '../../../../src/application/moderation-vote/ballots';
import type { ModerationVote } from '../../../../src/persistence/repositories/moderation-vote.repo';

const TARGET = 'target';
const voter = (index: number): string => `voter-${String(index)}`;

type Ballots = NonNullable<ModerationVote['ballots']>;

const member = (id: string, roles: readonly string[] = [], bot = false) => ({
  id,
  user: { id, bot },
  roles: { cache: new Map(roles.map((role) => [role, {}])) },
});

const vote = (ballots: Ballots, voterRoleIds: readonly string[] = []) => ({
  targetId: TARGET,
  voterRoleIds: [...voterRoleIds],
  ballots,
});

const guildWith = (present: (id: string) => ReturnType<typeof member> | undefined) => {
  const fetch = vi.fn(async ({ user }: { user: string | readonly string[] }) => {
    if (typeof user === 'string') {
      const found = present(user);
      if (!found) throw Object.assign(new Error('Unknown Member'), { code: 10007 });
      return found;
    }
    return new Map(user.flatMap((id) => (present(id) ? [[id, present(id)]] : [])));
  });
  return { guild: { members: { fetch } } as never, fetch };
};

describe('countValidBallots', () => {
  it('fetches voters in batches of at most 100 and counts the same ballots as before', async () => {
    const ballots: Ballots = Object.fromEntries(
      Array.from({ length: 250 }, (_, i) => [voter(i), i % 5 === 0 ? 'no' : 'yes'] as const),
    );
    const { guild, fetch } = guildWith((id) => member(id));

    await expect(countValidBallots(guild, vote(ballots))).resolves.toEqual({ yes: 200, no: 50 });

    expect(fetch).toHaveBeenCalledTimes(3);
    const sizes = fetch.mock.calls.map(([options]) => (options.user as string[]).length);
    expect(sizes).toEqual([100, 100, 50]);
  });

  it('treats voters missing from the batch as having left, and still drops ineligible ones', async () => {
    const { guild } = guildWith((id) =>
      id === voter(1)
        ? undefined
        : id === voter(2)
          ? member(id, ['role'], true)
          : id === voter(3)
            ? member(id, ['other'])
            : member(id, ['role']),
    );
    const ballots: Ballots = {
      [voter(1)]: 'yes',
      [voter(2)]: 'yes',
      [voter(3)]: 'yes',
      [voter(4)]: 'yes',
      [voter(5)]: 'no',
      [voter(6)]: 'yes',
      [TARGET]: 'no',
    };

    await expect(
      countValidBallots(guild, vote(ballots, ['role']), new Set([voter(6)])),
    ).resolves.toEqual({ yes: 1, no: 1 });
  });

  it('makes no request when nobody voted', async () => {
    const { guild, fetch } = guildWith((id) => member(id));
    await expect(countValidBallots(guild, vote({}))).resolves.toEqual({ yes: 0, no: 0 });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('falls back to one fetch per voter when the gateway refuses a batch', async () => {
    const { guild, fetch } = guildWith((id) => (id === voter(2) ? undefined : member(id)));
    const single = fetch.getMockImplementation();
    fetch.mockImplementation(async (options) => {
      if (Array.isArray(options.user)) throw new Error('Gateway rate limited');
      return single!(options);
    });

    await expect(
      countValidBallots(guild, vote({ [voter(1)]: 'yes', [voter(2)]: 'yes', [voter(3)]: 'no' })),
    ).resolves.toEqual({ yes: 1, no: 1 });
    expect(fetch).toHaveBeenCalledWith({ user: voter(1), force: true });
  });

  it('fails when Discord cannot answer the batch or a single fetch', async () => {
    const { guild, fetch } = guildWith((id) => member(id));
    fetch.mockRejectedValue(new Error('Service Unavailable'));
    await expect(countValidBallots(guild, vote({ [voter(1)]: 'yes' }))).rejects.toThrow(
      'Service Unavailable',
    );
  });
});
