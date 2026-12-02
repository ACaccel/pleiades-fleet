/* eslint-disable import-x/first */
import { Collection } from 'discord.js';
import { afterEach, describe, expect, it, vi } from 'vitest';

const scheduled: Array<{ when: Date; run: () => void; cancel: ReturnType<typeof vi.fn> }> = [];
vi.mock('node-schedule', () => ({
  default: {
    scheduleJob: (when: Date, run: () => void) => {
      const job = { when, run, cancel: vi.fn() };
      scheduled.push(job);
      return job;
    },
  },
}));

import type { ModerationVoteDeps } from '../../../../src/application/moderation-vote/deps';
import {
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

const GUILD = 'g1';
const NOW = 10_000_000;

/** A `/ban_user` vote started before buttons existed, still counted from 👍 reactions. */
const vote = (overrides: Partial<ModerationVote> = {}): ModerationVote => ({
  id: 'vote-1',
  botId: 'bot-1',
  guildId: GUILD,
  channelId: 'c1',
  messageId: 'm1',
  kind: 'timeout',
  ballotMode: 'reaction',
  targetId: 'target',
  initiatorId: 'initiator',
  threshold: { mode: 'fixed', required: 2 },
  voterRoleIds: [],
  durationMinutes: 2,
  endsAt: NOW - 1000,
  status: 'open',
  createdAt: NOW - 60_000,
  ...overrides,
});

const harness = (options: { voters?: readonly string[]; enabled?: boolean } = {}) => {
  const repo = new FakeModerationVoteRepo();
  const timeout = vi.fn(async () => undefined);
  const target = { id: 'target', moderatable: true, timeout, user: { tag: 'target#1' } };
  const voters = options.voters ?? ['v1', 'v2'];
  const reply = vi.fn(async () => undefined);
  const judgeMessage = {
    reply,
    reactions: {
      resolve: () => ({
        count: voters.length + 1,
        users: {
          fetch: vi.fn(
            async () => new Collection(voters.map((id) => [id, { id, bot: false }] as const)),
          ),
        },
      }),
    },
  };
  const send = vi.fn(async () => undefined);
  const fetchMessage = vi.fn(async () => judgeMessage);
  const channel = { id: 'c1', isSendable: () => true, send, messages: { fetch: fetchMessage } };
  const guild = {
    id: GUILD,
    channels: { cache: new Map() },
    members: {
      fetch: vi.fn(async ({ user }: { user: string }) =>
        user === 'target' ? target : { id: user, roles: { cache: new Map() } },
      ),
    },
  };
  const enabled = vi.fn(() => options.enabled ?? true);
  const logger = spyLogger();
  const deps: ModerationVoteDeps = {
    client: {
      guilds: { cache: new Map([[GUILD, guild]]), fetch: vi.fn(async () => null) },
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
  return { deps, repo, timeout, reply, send, fetchMessage, enabled, logger };
};

afterEach(() => {
  scheduled.length = 0;
});

describe('settleModerationVote', () => {
  it('times the target out once the threshold is met and records the pass', async () => {
    const h = harness();
    h.repo.seed(vote());
    await settleModerationVote(h.deps, GUILD, 'vote-1');
    expect(h.timeout).toHaveBeenCalledWith(120_000, 'replies:ban_user.timeout_reason');
    expect(h.reply).toHaveBeenCalledWith('replies:ban_user.timed_out');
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
    const h = harness({ voters: ['v1'] });
    h.repo.seed(vote({ threshold: { mode: 'dynamic', required: 2, active: 4, ratioPercent: 30 } }));
    await settleModerationVote(h.deps, GUILD, 'vote-1');
    expect(h.reply).toHaveBeenCalledWith('replies:ban_user.vote_failed');
    expect(h.timeout).not.toHaveBeenCalled();
    expect(h.repo.votes.get('vote-1')?.status).toBe('failed');
  });

  it('cancels when the feature was switched off meanwhile', async () => {
    const h = harness({ enabled: false });
    h.repo.seed(vote());
    await settleModerationVote(h.deps, GUILD, 'vote-1');
    expect(h.reply).toHaveBeenCalledWith('replies:ban_user.vote_cancelled');
    expect(h.repo.votes.get('vote-1')?.status).toBe('cancelled');
  });

  it('cancels a vote whose voter roles changed after it started', async () => {
    const h = harness();
    h.repo.seed(vote({ voterRoleIds: ['old-role'] }));
    await settleModerationVote(h.deps, GUILD, 'vote-1');
    expect(h.reply).toHaveBeenCalledWith('replies:ban_user.vote_cancelled');
    expect(h.timeout).not.toHaveBeenCalled();
  });

  it('cancels without punishment when restarted more than five minutes late', async () => {
    const h = harness();
    h.repo.seed(vote({ endsAt: NOW - TIMEOUT_VOTE_GRACE_MS - 1 }));
    await settleModerationVote(h.deps, GUILD, 'vote-1');
    expect(h.reply).toHaveBeenCalledWith('replies:ban_user.vote_expired');
    expect(h.timeout).not.toHaveBeenCalled();
    expect(h.repo.votes.get('vote-1')?.status).toBe('cancelled');
  });

  it('enforces a vote restarted within the five-minute grace', async () => {
    const h = harness();
    h.repo.seed(vote({ endsAt: NOW - TIMEOUT_VOTE_GRACE_MS }));
    await settleModerationVote(h.deps, GUILD, 'vote-1');
    expect(h.timeout).toHaveBeenCalledTimes(1);
  });

  it('posts in the channel when the vote message is gone', async () => {
    const h = harness();
    h.fetchMessage.mockRejectedValue(new Error('Unknown Message'));
    h.repo.seed(vote());
    await settleModerationVote(h.deps, GUILD, 'vote-1');
    expect(h.send).toHaveBeenCalledWith({
      content: 'replies:ban_user.cannot_get_votes',
      allowedMentions: { parse: [] },
    });
    expect(h.repo.votes.get('vote-1')?.status).toBe('cancelled');
  });

  it('closes the vote as cancelled when judgement throws', async () => {
    const h = harness();
    h.timeout.mockRejectedValue(new Error('Missing Permissions'));
    h.reply.mockRejectedValueOnce(new Error('send failed'));
    h.repo.seed(vote());
    await expect(settleModerationVote(h.deps, GUILD, 'vote-1')).rejects.toThrow('send failed');
    expect(h.repo.votes.get('vote-1')?.status).toBe('cancelled');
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

  it('announces an expired vote in the channel when its message was never bound', async () => {
    const h = harness();
    h.repo.seed(vote({ messageId: null, endsAt: NOW - TIMEOUT_VOTE_GRACE_MS - 1 }));
    await settleModerationVote(h.deps, GUILD, 'vote-1');
    expect(h.send).toHaveBeenCalledWith({
      content: 'replies:ban_user.vote_expired',
      allowedMentions: { parse: [] },
    });
  });

  it('does not time out a target who left or is no longer moderatable', async () => {
    const left = harness();
    left.repo.seed(vote());
    const guild = left.deps.client.guilds.cache.get(GUILD) as unknown as {
      members: { fetch: ReturnType<typeof vi.fn> };
    };
    guild.members.fetch.mockImplementation(async ({ user }: { user: string }) => {
      if (user === 'target') throw Object.assign(new Error('Unknown Member'), { code: 10007 });
      return { id: user, roles: { cache: new Map() } };
    });
    await settleModerationVote(left.deps, GUILD, 'vote-1');
    expect(left.reply).toHaveBeenCalledWith('replies:ban_user.target_ineligible');
    expect(left.repo.votes.get('vote-1')?.status).toBe('cancelled');

    const failing = harness();
    failing.repo.seed(vote());
    const other = failing.deps.client.guilds.cache.get(GUILD) as unknown as {
      members: { fetch: ReturnType<typeof vi.fn> };
    };
    other.members.fetch.mockImplementation(async ({ user }: { user: string }) => {
      if (user === 'target') throw new Error('Service Unavailable');
      return { id: user, roles: { cache: new Map() } };
    });
    await expect(settleModerationVote(failing.deps, GUILD, 'vote-1')).rejects.toThrow(
      'Service Unavailable',
    );
  });

  it('cancels a pass when moderation is switched off during counting', async () => {
    const h = harness();
    h.enabled.mockReturnValueOnce(true).mockReturnValue(false);
    h.repo.seed(vote());
    await settleModerationVote(h.deps, GUILD, 'vote-1');
    expect(h.reply).toHaveBeenCalledWith('replies:ban_user.vote_cancelled');
    expect(h.timeout).not.toHaveBeenCalled();
  });
});
