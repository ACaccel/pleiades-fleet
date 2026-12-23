import { afterEach, describe, expect, it, vi } from 'vitest';
import { scheduled } from '../../../helpers/fake-node-schedule';

import type { ModerationVoteDeps } from '../../../../src/application/moderation-vote/deps';
import {
  MODERATION_VOTE_VENUE_GIVE_UP_MS,
  moderationVoteJobKey,
  rebootModerationVotes,
  scheduleModerationVote,
  settleModerationVote,
} from '../../../../src/application/moderation-vote/service';
import { TIMEOUT_VOTE_GRACE_MS } from '../../../../src/application/moderation-vote/timeout-vote';
import { err, ok } from '../../../../src/core/result';
import { databaseErrorFrom } from '../../../../src/persistence/error-translator';
import type { ModerationVote } from '../../../../src/persistence/repositories/moderation-vote.repo';

import { FakeModerationVoteRepo } from '../../../fixtures/moderation-vote-repo';
import { echoTranslator, spyLogger } from '../../../fixtures/runtime';
import { CardRefreshCoalescer } from '../../../../src/core/scheduling';
import { MemberPunishments } from '../../../../src/application/moderation-vote/member-punishments';
import { batchAwareMemberFetch } from '../../../fixtures/discord/member-builder';
import { v2Text } from '../../../fixtures/discord/v2-card';

vi.mock(
  'node-schedule',
  async () => (await import('../../../helpers/fake-node-schedule')).fakeNodeSchedule,
);

type TimeoutVote = Extract<ModerationVote, { readonly kind: 'timeout' }>;

const GUILD = 'g1';
const NOW = 10_000_000;

/** A `/vote timeout` vote with two yes ballots. */
const vote = (overrides: Partial<TimeoutVote> = {}): TimeoutVote => ({
  id: 'vote-1',
  botId: 'bot-1',
  guildId: GUILD,
  channelId: 'c1',
  messageId: 'm1',
  kind: 'timeout',
  targetId: 'target',
  initiatorId: 'initiator',
  threshold: { mode: 'fixed', required: 2 },
  voterRoleIds: [],
  durationMinutes: 2,
  endsAt: NOW - 1000,
  status: 'open',
  createdAt: NOW - 60_000,
  ballots: { v1: 'yes', v2: 'yes' },
  ...overrides,
});

const harness = (options: { enabled?: boolean } = {}) => {
  const repo = new FakeModerationVoteRepo();
  const timeout = vi.fn(async () => undefined);
  const target = {
    id: 'target',
    moderatable: true,
    timeout,
    user: { id: 'target', bot: false, tag: 'target#1' },
    roles: { cache: new Map() },
  };
  const edit = vi.fn(async (_view: unknown) => undefined);
  const send = vi.fn(async () => undefined);
  const fetchMessage = vi.fn(async () => ({ edit }));
  const channel = { id: 'c1', isSendable: () => true, send, messages: { fetch: fetchMessage } };
  const guild = {
    id: GUILD,
    channels: { cache: new Map() },
    members: {
      fetch: vi.fn(
        batchAwareMemberFetch(async (user: string) =>
          user === 'target'
            ? target
            : { id: user, user: { id: user, bot: false }, roles: { cache: new Map() } },
        ),
      ),
    },
  };
  const enabled = vi.fn(() => options.enabled ?? true);
  const logger = spyLogger();
  const deps: ModerationVoteDeps = {
    client: {
      guilds: {
        cache: new Map([[GUILD, guild]]),
        fetch: vi.fn(async () => {
          throw discordError(10004);
        }),
      },
      channels: { cache: new Map([['c1', channel]]) },
    } as never,
    botId: 'bot-1',
    registry: {
      getRepos: () => ({ moderationVote: repo, threadModeration: {} as never }),
      getChannel: () => undefined,
      listGuildIds: () => [GUILD],
    },
    jobMap: new Map(),
    cardRefresher: new CardRefreshCoalescer(),
    punishments: new MemberPunishments(() => NOW),
    logger,
    translator: echoTranslator(),
    settings: {
      get: () => ({ settings: { moderationVote: { voterRoleIds: [] } } }) as never,
      isEnabled: enabled,
    },
    personaName: () => 'Persona',
    isAdmin: () => false,
    threadModerationEnabled: true,
    now: () => NOW,
  };
  return { deps, repo, timeout, edit, send, fetchMessage, enabled, logger };
};

const discordError = (code: number) => Object.assign(new Error('Unknown'), { code });
const serverError = () => Object.assign(new Error('Internal Server Error'), { status: 500 });

/** `deps` whose channel cache is empty, so every channel goes through `fetchChannel`. */
const withChannelFetch = (
  deps: ModerationVoteDeps,
  fetchChannel: ReturnType<typeof vi.fn>,
): ModerationVoteDeps => ({
  ...deps,
  client: {
    guilds: deps.client.guilds,
    channels: { cache: new Map(), fetch: fetchChannel },
  } as never,
});

/** The text of the last card edit. */
const cardText = (edit: ReturnType<typeof vi.fn>): string =>
  v2Text(edit.mock.calls.at(-1)?.[0] as never);

afterEach(() => {
  scheduled.length = 0;
});

describe('settleModerationVote', () => {
  it('times the target out once the threshold is met and records the pass', async () => {
    const h = harness();
    h.repo.seed(vote());
    await settleModerationVote(h.deps, GUILD, 'vote-1');
    expect(h.timeout).toHaveBeenCalledWith(120_000, 'replies:ban_user.timeout_reason');
    expect(cardText(h.edit)).toContain('replies:ban_user.result_passed');
    expect(h.repo.votes.get('vote-1')).toMatchObject({ status: 'passed', closedAt: NOW });
  });

  it('judges a vote at most once', async () => {
    const h = harness();
    h.repo.seed(vote());
    await Promise.all([
      settleModerationVote(h.deps, GUILD, 'vote-1'),
      settleModerationVote(h.deps, GUILD, 'vote-1'),
    ]);
    expect(h.timeout).toHaveBeenCalledTimes(1);
  });

  it('records a failed vote below the frozen threshold', async () => {
    const h = harness();
    h.repo.seed(
      vote({
        threshold: { mode: 'dynamic', required: 2, active: 4, ratioPercent: 30 },
        ballots: { v1: 'yes' },
      }),
    );
    await settleModerationVote(h.deps, GUILD, 'vote-1');
    expect(cardText(h.edit)).toContain('replies:ban_user.result_failed');
    expect(h.timeout).not.toHaveBeenCalled();
    expect(h.repo.votes.get('vote-1')?.status).toBe('failed');
  });

  it('cancels when the feature was switched off meanwhile', async () => {
    const h = harness({ enabled: false });
    h.repo.seed(vote());
    await settleModerationVote(h.deps, GUILD, 'vote-1');
    expect(cardText(h.edit)).toContain('replies:ban_user.reason_disabled');
    expect(h.repo.votes.get('vote-1')?.status).toBe('cancelled');
  });

  it('cancels a vote whose voter roles changed after it started', async () => {
    const h = harness();
    h.repo.seed(vote({ voterRoleIds: ['old-role'] }));
    await settleModerationVote(h.deps, GUILD, 'vote-1');
    expect(cardText(h.edit)).toContain('replies:ban_user.reason_disabled');
    expect(h.timeout).not.toHaveBeenCalled();
  });

  it('cancels without punishment when restarted more than five minutes late', async () => {
    const h = harness();
    h.repo.seed(vote({ endsAt: NOW - TIMEOUT_VOTE_GRACE_MS - 1 }));
    await settleModerationVote(h.deps, GUILD, 'vote-1');
    expect(cardText(h.edit)).toContain('replies:ban_user.reason_expired');
    expect(h.timeout).not.toHaveBeenCalled();
    expect(h.repo.votes.get('vote-1')?.status).toBe('cancelled');
  });

  it('enforces a vote restarted within the five-minute grace', async () => {
    const h = harness();
    h.repo.seed(vote({ endsAt: NOW - TIMEOUT_VOTE_GRACE_MS }));
    await settleModerationVote(h.deps, GUILD, 'vote-1');
    expect(h.timeout).toHaveBeenCalledTimes(1);
  });

  it('throws while the guild database is unavailable, leaving the vote open', async () => {
    const h = harness();
    h.repo.seed(vote());
    const deps = { ...h.deps, registry: { ...h.deps.registry, getRepos: () => undefined } };
    await expect(settleModerationVote(deps, GUILD, 'vote-1')).rejects.toThrow('unavailable');
    expect(h.repo.votes.get('vote-1')?.status).toBe('open');
  });
});

describe('scheduleModerationVote and rebootModerationVotes', () => {
  it('schedules a future deadline and replaces an earlier job for the same vote', () => {
    const h = harness();
    scheduleModerationVote(h.deps, { id: 'vote-1', guildId: GUILD, endsAt: NOW + 5000 });
    scheduleModerationVote(h.deps, { id: 'vote-1', guildId: GUILD, endsAt: NOW + 5000 });
    expect(scheduled).toHaveLength(2);
    expect(scheduled[0]?.cancel).toHaveBeenCalled();
    expect(scheduled[1]?.when).toEqual(new Date(NOW + 5000));
    expect(h.deps.jobMap.has(moderationVoteJobKey('vote-1'))).toBe(true);
  });

  it('reschedules open votes and settles overdue ones immediately', async () => {
    const h = harness();
    h.repo.seed(vote({ id: 'future', endsAt: NOW + 60_000 }));
    h.repo.seed(vote({ id: 'overdue' }));
    h.repo.seed(vote({ id: 'closed', status: 'passed' }));
    h.repo.seed(vote({ id: 'other', botId: 'other-bot' }));
    await rebootModerationVotes(h.deps);
    expect(scheduled.map((job) => job.when)).toEqual([new Date(NOW + 60_000)]);
    await vi.waitFor(() => expect(h.repo.votes.get('overdue')?.status).toBe('passed'));
    expect(h.repo.votes.get('future')?.status).toBe('open');
    expect(h.repo.votes.get('other')?.status).toBe('open');
  });

  it('re-judges a vote a restart interrupted but not one this process is judging', async () => {
    const h = harness();
    h.repo.seed(vote({ id: 'interrupted', status: 'judging' }));
    h.repo.judgedBy.set('interrupted', 'previous-process');
    await rebootModerationVotes(h.deps);
    await vi.waitFor(() => expect(h.repo.votes.get('interrupted')?.status).toBe('passed'));

    let release!: () => void;
    h.timeout.mockImplementationOnce(
      () => new Promise<undefined>((resolve) => (release = () => resolve(undefined))),
    );
    h.repo.seed(vote({ id: 'running' }));
    const settling = settleModerationVote(h.deps, GUILD, 'running');
    await vi.waitFor(() => expect(h.repo.votes.get('running')?.status).toBe('judging'));
    await rebootModerationVotes(h.deps, GUILD);
    expect(h.repo.votes.get('running')?.status).toBe('judging');
    release();
    await settling;
    expect(h.repo.votes.get('running')?.status).toBe('passed');
  });

  it('retries closing a judged vote so it does not stay locked', async () => {
    const h = harness();
    h.repo.seed(vote());
    const close = h.repo.close.bind(h.repo);
    let failures = 1;
    h.repo.close = (async (...args: Parameters<typeof close>) => {
      if (failures-- > 0) return err(databaseErrorFrom(new Error('blip'), { operation: 't' }));
      return close(...args);
    }) as typeof h.repo.close;
    await settleModerationVote(h.deps, GUILD, 'vote-1');
    expect(h.repo.votes.get('vote-1')?.status).toBe('passed');
  });

  it('limits recovery to the guild whose database came back and logs list failures', async () => {
    const h = harness();
    const listOpen = vi.fn(async () =>
      err(databaseErrorFrom(new Error('down'), { operation: 'test' })),
    );
    const deps = {
      ...h.deps,
      registry: {
        ...h.deps.registry,
        getRepos: () => ({
          moderationVote: {
            reopenInterrupted: async () => ok(0),
            listOpen,
            listPunishing: async () => ok([]),
          } as never,
          threadModeration: {} as never,
        }),
      },
    };
    await rebootModerationVotes(deps, 'recovered');
    expect(listOpen).toHaveBeenCalledTimes(3);
    expect(h.logger.error).toHaveBeenCalled();
  });
});

describe('timeout vote edge paths', () => {
  it('cancels silently when the guild or the channel is gone', async () => {
    const h = harness();
    h.repo.seed(vote({ guildId: 'gone' }));
    await settleModerationVote(h.deps, GUILD, 'vote-1');
    expect(h.repo.votes.get('vote-1')?.status).toBe('cancelled');
    const missing = harness();
    missing.repo.seed(vote({ channelId: 'missing' }));
    const deps = {
      ...missing.deps,
      client: {
        ...missing.deps.client,
        channels: { cache: new Map(), fetch: vi.fn(async () => null) },
        guilds: missing.deps.client.guilds,
      } as never,
    };
    await settleModerationVote(deps, GUILD, 'vote-1');
    expect(missing.repo.votes.get('vote-1')?.status).toBe('cancelled');
    expect(missing.send).not.toHaveBeenCalled();
  });

  it('cancels when Discord reports the channel deleted', async () => {
    const channelGone = harness();
    channelGone.repo.seed(vote({ channelId: 'missing' }));
    await settleModerationVote(
      withChannelFetch(channelGone.deps, vi.fn().mockRejectedValue(discordError(10003))),
      GUILD,
      'vote-1',
    );
    expect(channelGone.repo.votes.get('vote-1')?.status).toBe('cancelled');
    expect(scheduled).toHaveLength(0);
  });
});

describe('timeout votes while Discord is unavailable', () => {
  it('leaves the vote open and retries when the channel cannot be fetched', async () => {
    const h = harness();
    h.repo.seed(vote({ channelId: 'uncached' }));
    const fetchChannel = vi.fn().mockRejectedValue(serverError());
    const deps = withChannelFetch(h.deps, fetchChannel);

    await settleModerationVote(deps, GUILD, 'vote-1');

    expect(h.repo.votes.get('vote-1')?.status).toBe('open');
    expect(h.timeout).not.toHaveBeenCalled();
    expect(h.edit).not.toHaveBeenCalled();
    expect(h.send).not.toHaveBeenCalled();
    expect(h.logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ component: 'moderation-vote', voteId: 'vote-1' }),
      'moderation vote judgement postponed: Discord could not be reached',
    );
    expect(scheduled).toHaveLength(1);
    expect(scheduled[0]?.when.getTime()).toBeGreaterThan(Date.now());
    expect(deps.jobMap.has(moderationVoteJobKey('vote-1'))).toBe(true);

    fetchChannel.mockResolvedValue({
      id: 'uncached',
      isSendable: () => true,
      send: h.send,
      messages: { fetch: h.fetchMessage },
    });
    scheduled[0]?.run();
    await vi.waitFor(() => expect(h.repo.votes.get('vote-1')?.status).toBe('passed'));
    expect(h.timeout).toHaveBeenCalledTimes(1);
  });

  it('leaves the vote open when the guild cannot be fetched', async () => {
    const h = harness();
    h.repo.seed(vote({ guildId: 'uncached' }));
    (h.deps.client.guilds.fetch as ReturnType<typeof vi.fn>).mockRejectedValue(serverError());

    await settleModerationVote(h.deps, GUILD, 'vote-1');

    expect(h.repo.votes.get('vote-1')?.status).toBe('open');
    expect(scheduled).toHaveLength(1);
  });

  it('gives up and cancels once the venue stays unreachable long past the deadline', async () => {
    const h = harness();
    h.repo.seed(
      vote({ channelId: 'uncached', endsAt: NOW - MODERATION_VOTE_VENUE_GIVE_UP_MS - 1 }),
    );

    await settleModerationVote(
      withChannelFetch(h.deps, vi.fn().mockRejectedValue(serverError())),
      GUILD,
      'vote-1',
    );

    expect(h.repo.votes.get('vote-1')?.status).toBe('cancelled');
    expect(scheduled).toHaveLength(0);
  });
});
