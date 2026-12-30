/**
 * Unit tests for one social-feed pass.
 *
 * Three invariants are under test. **Cursor discipline**: the cursor
 * advances only past deliverable posts that reached Discord, so a failed
 * send is retried rather than skipped, and a fresh subscription never
 * backfills nor swallows a genuinely new post. **Shared reads**: one
 * `(platform, account)` pair costs exactly one upstream request per
 * pass however many guilds and channels follow it, and the `since` hint
 * that request carries must not hide posts from the subscription with
 * the oldest cursor. **Failure isolation**: a pass survives a bad
 * guild, subscription, upstream, or send, and says so in the log rather
 * than going quiet.
 *
 * The whole suite drives a fake platform rather than X — which is the
 * executable evidence that the poller is platform-neutral, since a
 * platform the shipped union never names completes the full path from
 * subscription to delivered message.
 */
import { describe, expect, it, vi, type MockInstance } from 'vitest';
import { MessageFlags, type Channel, type Client } from 'discord.js';
import { Types } from 'mongoose';

import { buildFakeFeedPlatform, buildFeedPost } from '../../../fixtures/social-feed/fake-platform';
import {
  createFeedFailureTracker,
  runFeedPass,
  type FeedPassDeps,
} from '../../../../src/plugins/social-feed/internal';
import { parseSocialFeedConfig } from '../../../../src/plugins/social-feed/config';
import {
  FeedPlatformRegistry,
  type FeedPlatform,
  type FeedPost,
  type FeedTimelineFetchOptions,
  type OrderedFeedPlatform,
  type SnapshotFeedPlatform,
} from '../../../../src/infra/social-feed';
import type { GuildRegistry } from '../../../../src/bot/guild-registry';
import type { Translator } from '../../../../src/core/i18n';
import type { Logger } from '../../../../src/core/logger';
import { echoTranslator, silentLogger } from '../../../fixtures/runtime';
import type { Repos } from '../../../../src/persistence/repositories';
import type { FeedSubscriptionDoc } from '../../../../src/persistence/schemas/feed-subscription.schema';
import { createFakeClock } from '../../../../src/core/time';
import { ok, err } from '../../../../src/core/result';
import { DatabaseError, FeedError } from '../../../../src/core/errors';
import type { FeedPreview } from '../../../../src/infra/social-feed';
import { buildFakeClient } from '../../../fixtures/discord/client-builder';

const ACCOUNT = 'someaccount';
const GUILD = 'guild-1';
const CHANNEL = 'channel-1';
const NOW_MS = 1_787_800_000_000;
const PHOTO = { kind: 'photo', url: 'https://cdn.invalid/a.jpg' } as const;

const fakeTranslator: Translator = {
  ...echoTranslator(),
  t: (key, params) => `${key}:${JSON.stringify(params ?? {})}`,
};

/**
 * Logger whose children are itself, so `logError`'s `.child()` call is
 * observable. Child bindings are recorded rather than discarded, so a
 * regression that dropped or mis-passed the `guildId` scope is visible
 * and not just the call count.
 */
const makeLogger = (): {
  logger: Logger;
  error: MockInstance;
  warn: MockInstance;
  bindings: Record<string, unknown>[];
} => {
  const logger = silentLogger();
  const bindings: Record<string, unknown>[] = [];
  vi.spyOn(logger, 'child').mockImplementation((b) => {
    bindings.push(b);
    return logger;
  });
  return { logger, error: vi.spyOn(logger, 'error'), warn: vi.spyOn(logger, 'warn'), bindings };
};

/** A post the default (`media_only`) filter accepts. */
const post = (overrides: Partial<FeedPost> & Pick<FeedPost, 'id'>): FeedPost =>
  buildFeedPost({
    authorAccount: ACCOUNT,
    createdTimestamp: Number(overrides.id) * 10,
    media: [PHOTO],
    ...overrides,
  });

/** A stored subscription with the defaults every case starts from. */
const subscription = (overrides: Partial<FeedSubscriptionDoc> = {}): FeedSubscriptionDoc =>
  ({
    _id: new Types.ObjectId(),
    platform: 'fake',
    account: ACCOUNT,
    channel_id: CHANNEL,
    created_by: 'user-1',
    created_at: NOW_MS,
    filter: { media: 'media_only' },
    ...overrides,
  }) as FeedSubscriptionDoc;

interface ReposHandle {
  readonly repos: Repos;
  readonly advanceCursor: ReturnType<typeof vi.fn>;
  readonly deleteWhere: ReturnType<typeof vi.fn>;
  /** Cursor state as the fake store holds it, keyed by subscription id. */
  seenOf(sub: FeedSubscriptionDoc): readonly string[] | undefined;
  cursorOf(sub: FeedSubscriptionDoc): { id: string; timestamp: number } | undefined;
}

/** In-memory subscription repo plus the spies each case asserts on. */
const makeRepos = (
  subs: readonly FeedSubscriptionDoc[],
  overrides: { listFails?: boolean; advanceFails?: boolean } = {},
): ReposHandle => {
  const cursors = new Map<string, { id: string; timestamp: number }>();
  const seen = new Map<string, readonly string[]>();
  const advanceCursor = vi.fn(
    async (
      id: Types.ObjectId,
      lastSeenId: string,
      ts: number,
      processedIds?: readonly string[],
    ) => {
      if (overrides.advanceFails === true) {
        return err(
          new DatabaseError({
            code: 'DATABASE_UNKNOWN',
            messageKey: 'errors:db.unavailable',
            context: { operation: 'test' },
          }),
        );
      }
      cursors.set(id.toString(), { id: lastSeenId, timestamp: ts });
      if (processedIds !== undefined) seen.set(id.toString(), [...processedIds]);
      return ok(undefined);
    },
  );
  const deleteWhere = vi.fn(async () => ok([]));
  const repos = {
    feedSubscription: {
      list: async () =>
        overrides.listFails === true
          ? err(
              new DatabaseError({
                code: 'DATABASE_TIMEOUT',
                messageKey: 'errors:db.timeout',
                context: { operation: 'test' },
              }),
            )
          : // Reads reflect what earlier passes wrote, so a
            // seed-then-forward sequence can be driven end to end.
            ok(
              subs.map((sub) => {
                const cursor = cursors.get(sub._id.toString());
                return cursor === undefined
                  ? sub
                  : {
                      ...sub,
                      last_seen_id: cursor.id,
                      last_seen_timestamp: cursor.timestamp,
                      ...(seen.has(sub._id.toString())
                        ? { seen_ids: seen.get(sub._id.toString()) }
                        : {}),
                    };
              }),
            ),
      advanceCursor,
      deleteWhere,
    },
  } as unknown as Repos;
  return {
    repos,
    advanceCursor,
    deleteWhere,
    cursorOf: (sub) => cursors.get(sub._id.toString()),
    seenOf: (sub) => seen.get(sub._id.toString()) ?? sub.seen_ids,
  };
};

/** Payload shape `sendFeedPost` hands to `channel.send`. */
interface SendPayload {
  /** Absent on a Components V2 card, which carries its announcement inside. */
  readonly content?: string;
  readonly flags?: number;
  readonly components?: unknown[];
  readonly allowedMentions: unknown;
}
type SendSpy = ReturnType<typeof vi.fn<(payload: SendPayload) => Promise<undefined>>>;

const makeSend = (): SendSpy => vi.fn(async () => undefined);

const makeChannel = (send: SendSpy, sendable = true): Channel =>
  ({ isSendable: () => sendable, send }) as unknown as Channel;

/**
 * Client whose channel lookup goes through the owning guild, matching
 * the production path: a channel is reachable only from the guild that
 * holds it, so a stored id can never address another guild's channel.
 */
const makeClient = (guildChannels: ReadonlyMap<string, ReadonlyMap<string, Channel>>): Client =>
  buildFakeClient({
    guilds: {
      cache: {
        get: (guildId: string) => {
          const channels = guildChannels.get(guildId);
          return channels === undefined
            ? undefined
            : { channels: { cache: { get: (id: string) => channels.get(id) } } };
        },
      },
    },
  });

interface HarnessInput {
  readonly platformOverrides?: Partial<FeedPlatform>;
  readonly posts?: readonly FeedPost[];
  readonly fetchFails?: boolean;
  /** Guilds in the registry, each with its own repo handle. */
  readonly guilds?: ReadonlyMap<string, Repos | undefined>;
  readonly repos?: Repos;
  /** Channels of the default guild, keyed by channel id. */
  readonly channels?: ReadonlyMap<string, Channel>;
  readonly channel?: Channel;
  /** Full control: channels per guild, for the multi-guild cases. */
  readonly guildChannels?: ReadonlyMap<string, ReadonlyMap<string, Channel>>;
  /** Platforms the registry holds; defaults to the single fake platform. */
  readonly registerFakePlatform?: boolean;
  /** Additional platforms registered alongside the default fake one. */
  readonly extraPlatforms?: readonly FeedPlatform[];
  /** Guild id whose `getRepos` throws, for the collection-boundary case. */
  readonly throwForGuild?: string;
  readonly maxPostsPerPoll?: number;
}

/** Past the age at which the failure tracker reports an outage. */
const REPORT_AFTER_MS = 30 * 60 * 1000;

const harness = (
  input: HarnessInput = {},
): {
  deps: FeedPassDeps;
  fetchTimeline: ReturnType<typeof vi.fn>;
  clock: ReturnType<typeof createFakeClock>;
  errorLog: MockInstance;
  warnLog: MockInstance;
  logBindings: Record<string, unknown>[];
} => {
  const fake = buildFakeFeedPlatform({
    posts: input.posts ?? [],
    failWith:
      input.fetchFails === true
        ? new FeedError({
            code: 'FEED_NOT_FOUND',
            messageKey: 'errors:feed.not_found',
            context: { operation: 'test' },
          })
        : undefined,
  });
  const platforms = new FeedPlatformRegistry([
    ...(input.registerFakePlatform === false
      ? []
      : [{ ...fake.platform, ...input.platformOverrides }]),
    ...(input.extraPlatforms ?? []),
  ]);

  const guilds = input.guilds ?? new Map([[GUILD, input.repos]]);
  const registry: GuildRegistry = {
    listGuildIds: () => [...guilds.keys()],
    getRepos: (guildId: string) => {
      if (guildId === input.throwForGuild) throw new Error('registry exploded');
      return guilds.get(guildId);
    },
    getChannel: () => undefined,
  };

  const channels =
    input.channels ?? new Map(input.channel === undefined ? [] : [[CHANNEL, input.channel]]);
  // Every channel belongs to the default guild unless a case says
  // otherwise; the multi-guild cases pass `guildChannels` directly.
  const client = makeClient(input.guildChannels ?? new Map([[GUILD, channels]]));

  const config = parseSocialFeedConfig({
    enabled: true,
    platforms: { x: {} },
    maxPostsPerPoll: input.maxPostsPerPoll ?? 5,
  });

  const { logger, error, warn, bindings } = makeLogger();
  const clock = createFakeClock(NOW_MS);
  return {
    deps: {
      platforms,
      registry,
      client,
      translator: fakeTranslator,
      logger,
      clock,
      config,
      failures: createFeedFailureTracker({ logger, clock }),
    },
    fetchTimeline: fake.fetchTimeline,
    clock,
    errorLog: error,
    warnLog: warn,
    logBindings: bindings,
  };
};

describe('runFeedPass — a fake platform end to end', () => {
  it('carries a subscription on a platform outside the shipped union all the way to a message', async () => {
    // The framework's promise of neutrality, executed: no XPlatform, no
    // HTTP, no snowflake arithmetic — only the FeedPlatform contract.
    const send = makeSend();
    const sub = subscription({ last_seen_id: '5', last_seen_timestamp: 50 });
    const { repos, cursorOf } = makeRepos([sub]);
    const { deps } = harness({ posts: [post({ id: '10' })], repos, channel: makeChannel(send) });

    await runFeedPass(deps, false);

    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]?.[0].content).toContain('https://fake.invalid/10');
    expect(send.mock.calls[0]?.[0].allowedMentions).toEqual({ parse: [] });
    expect(cursorOf(sub)).toEqual({ id: '10', timestamp: 100 });
  });
});

describe('runFeedPass — shared upstream reads', () => {
  it('reads one account once per pass however many guilds subscribe to it', async () => {
    const sendA = makeSend();
    const sendB = makeSend();
    const subA = subscription({ last_seen_id: '5', last_seen_timestamp: 50 });
    const subB = subscription({
      channel_id: 'channel-2',
      last_seen_id: '5',
      last_seen_timestamp: 50,
    });
    const a = makeRepos([subA]);
    const b = makeRepos([subB]);
    const { deps, fetchTimeline } = harness({
      posts: [post({ id: '10' })],
      guilds: new Map([
        ['g-a', a.repos],
        ['g-b', b.repos],
      ]),
      guildChannels: new Map([
        ['g-a', new Map([[CHANNEL, makeChannel(sendA)]])],
        ['g-b', new Map([['channel-2', makeChannel(sendB)]])],
      ]),
    });

    await runFeedPass(deps, false);

    expect(fetchTimeline).toHaveBeenCalledTimes(1);
    // Each subscription still advances its own cursor.
    expect(a.cursorOf(subA)?.id).toBe('10');
    expect(b.cursorOf(subB)?.id).toBe('10');
    expect(sendA).toHaveBeenCalledTimes(1);
    expect(sendB).toHaveBeenCalledTimes(1);
  });

  it('reads one account once per pass however many channels in one guild subscribe to it', async () => {
    const send = makeSend();
    const first = subscription({ last_seen_id: '5', last_seen_timestamp: 50 });
    const second = subscription({
      channel_id: 'channel-2',
      last_seen_id: '5',
      last_seen_timestamp: 50,
    });
    const { repos, cursorOf } = makeRepos([first, second]);
    const { deps, fetchTimeline } = harness({
      posts: [post({ id: '10' })],
      repos,
      channels: new Map([
        [CHANNEL, makeChannel(send)],
        ['channel-2', makeChannel(send)],
      ]),
    });

    await runFeedPass(deps, false);

    expect(fetchTimeline).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(2);
    expect(cursorOf(first)?.id).toBe('10');
    expect(cursorOf(second)?.id).toBe('10');
  });

  it('reads two different accounts separately', async () => {
    const other = subscription({
      account: 'otheraccount',
      last_seen_id: '5',
      last_seen_timestamp: 50,
    });
    const mine = subscription({ last_seen_id: '5', last_seen_timestamp: 50 });
    const { repos } = makeRepos([mine, other]);
    const { deps, fetchTimeline } = harness({ repos, channel: makeChannel(makeSend()) });

    await runFeedPass(deps, false);

    expect(fetchTimeline).toHaveBeenCalledTimes(2);
  });

  it('sends the smallest cursor timestamp in the group as `since`', async () => {
    // `since` gates the 204 and does not filter, so a higher value could
    // report "nothing newer" for the whole group while the subscription
    // with the older cursor still had posts to receive.
    const behind = subscription({ last_seen_id: '5', last_seen_timestamp: 50 });
    const ahead = subscription({
      channel_id: 'channel-2',
      last_seen_id: '9',
      last_seen_timestamp: 90,
    });
    const { repos } = makeRepos([behind, ahead]);
    const { deps, fetchTimeline } = harness({ repos, channel: makeChannel(makeSend()) });

    await runFeedPass(deps, false);

    expect(fetchTimeline).toHaveBeenCalledWith(ACCOUNT, { sinceTimestamp: 50 });
  });

  it('takes the smallest cursor across guilds, not just within one', async () => {
    const behind = subscription({ last_seen_id: '5', last_seen_timestamp: 50 });
    const ahead = subscription({ last_seen_id: '9', last_seen_timestamp: 90 });
    const { deps, fetchTimeline } = harness({
      guilds: new Map([
        ['g-ahead', makeRepos([ahead]).repos],
        ['g-behind', makeRepos([behind]).repos],
      ]),
      channel: makeChannel(makeSend()),
    });

    await runFeedPass(deps, false);

    expect(fetchTimeline).toHaveBeenCalledWith(ACCOUNT, { sinceTimestamp: 50 });
  });

  it('drops `since` when any subscription in the group has no cursor yet', async () => {
    const seeded = subscription({ last_seen_id: '9', last_seen_timestamp: 90 });
    const fresh = subscription({ channel_id: 'channel-2' });
    const { repos } = makeRepos([seeded, fresh]);
    const { deps, fetchTimeline } = harness({ repos, channel: makeChannel(makeSend()) });

    await runFeedPass(deps, false);

    expect(fetchTimeline).toHaveBeenCalledWith(ACCOUNT, { sinceTimestamp: undefined });
  });

  it('keeps one account name on two platforms in separate groups', async () => {
    // The grouping key must carry the platform: two platforms hosting
    // the same account name would otherwise collapse into one read and
    // cross-deliver each other's posts.
    const fakeSend = makeSend();
    const otherSend = makeSend();
    const other = buildFakeFeedPlatform({
      id: 'fake2',
      posts: [post({ id: '11' })],
    });
    const onFake = subscription({ last_seen_id: '5', last_seen_timestamp: 50 });
    const onOther = subscription({
      platform: 'fake2',
      channel_id: 'channel-2',
      last_seen_id: '5',
      last_seen_timestamp: 50,
    });
    const { repos } = makeRepos([onFake, onOther]);
    const { deps, fetchTimeline } = harness({
      posts: [post({ id: '10' })],
      repos,
      extraPlatforms: [other.platform],
      channels: new Map([
        [CHANNEL, makeChannel(fakeSend)],
        ['channel-2', makeChannel(otherSend)],
      ]),
    });

    await runFeedPass(deps, false);

    expect(fetchTimeline).toHaveBeenCalledTimes(1);
    expect(other.fetchTimeline).toHaveBeenCalledTimes(1);
    expect(fakeSend.mock.calls[0]?.[0].content).toContain('/10');
    expect(otherSend.mock.calls[0]?.[0].content).toContain('/11');
  });

  it('treats two spellings of one account as a single group', async () => {
    // Accounts are normalised on write and compared case-insensitively
    // everywhere else, so a legacy document differing only in case must
    // not cost a second upstream read.
    const upper = subscription({
      account: 'SomeAccount',
      last_seen_id: '5',
      last_seen_timestamp: 50,
    });
    const lower = subscription({
      channel_id: 'channel-2',
      last_seen_id: '5',
      last_seen_timestamp: 50,
    });
    const { repos } = makeRepos([upper, lower]);
    const { deps, fetchTimeline } = harness({
      repos,
      channels: new Map([
        [CHANNEL, makeChannel(makeSend())],
        ['channel-2', makeChannel(makeSend())],
      ]),
    });

    await runFeedPass(deps, false);

    expect(fetchTimeline).toHaveBeenCalledTimes(1);
  });

  it('drops `since` on a full sweep so a same-second post cannot hide', async () => {
    const { repos } = makeRepos([subscription({ last_seen_id: '9', last_seen_timestamp: 90 })]);
    const { deps, fetchTimeline } = harness({ repos, channel: makeChannel(makeSend()) });

    await runFeedPass(deps, true);

    expect(fetchTimeline).toHaveBeenCalledWith(ACCOUNT, { sinceTimestamp: undefined });
  });
});

describe('runFeedPass — seeding a new subscription', () => {
  it('records the baseline and posts nothing', async () => {
    const send = makeSend();
    const sub = subscription();
    const { repos, cursorOf } = makeRepos([sub]);
    const { deps } = harness({
      posts: [post({ id: '10' }), post({ id: '30' })],
      repos,
      channel: makeChannel(send),
    });

    await runFeedPass(deps, false);

    expect(send).not.toHaveBeenCalled();
    expect(cursorOf(sub)).toEqual({ id: '30', timestamp: 300 });
  });

  it('seeds an empty timeline from the platform id floor, not from zero', async () => {
    // A '0' baseline is below every post ever published, so the next
    // full sweep — which drops `since` and returns the whole page —
    // would drain the account's back catalogue into the channel.
    const sub = subscription();
    const { repos, cursorOf } = makeRepos([sub]);
    const { deps } = harness({ posts: [], repos, channel: makeChannel(makeSend()) });

    await runFeedPass(deps, false);

    expect(cursorOf(sub)).toEqual({ id: String(NOW_MS), timestamp: Math.floor(NOW_MS / 1000) });
  });

  it('records the baseline even when the channel is unusable', async () => {
    // Seeding sends nothing, so a broken channel must not leave the
    // subscription unseeded: an unseeded member drops the `since` hint
    // for every other subscriber of the same account.
    const sub = subscription();
    const { repos, cursorOf } = makeRepos([sub]);
    const { deps, warnLog } = harness({
      posts: [post({ id: '10' })],
      repos,
      channels: new Map(),
    });

    await runFeedPass(deps, false);

    expect(cursorOf(sub)?.id).toBe('10');
    // Nothing was due for delivery, so the broken channel is not worth
    // a log line yet.
    expect(warnLog).not.toHaveBeenCalled();
  });

  it('does not backfill pre-existing posts on the full sweep after an empty first page', async () => {
    // A zero baseline sits below every post ever published, so the next
    // sweep — which drops `since` and returns the whole page — would drain
    // the account's back catalogue into the channel.
    const send = makeSend();
    const { repos } = makeRepos([subscription()]);
    const channels = new Map([[CHANNEL, makeChannel(send)]]);
    const backlog = [post({ id: '1787000000000' }), post({ id: '1787700000000' })];

    await runFeedPass(harness({ posts: [], repos, channels }).deps, false);
    await runFeedPass(harness({ posts: backlog, repos, channels }).deps, true);

    expect(send).not.toHaveBeenCalled();
  });

  it('still forwards a post published after an empty first page', async () => {
    const send = makeSend();
    const { repos } = makeRepos([subscription()]);
    const channels = new Map([[CHANNEL, makeChannel(send)]]);

    await runFeedPass(harness({ posts: [], repos, channels }).deps, false);
    // Published after the baseline was taken, so it is genuinely new.
    const fresh = [post({ id: '1787900000000' })];
    await runFeedPass(harness({ posts: fresh, repos, channels }).deps, false);

    expect(send).toHaveBeenCalledTimes(1);
  });

  it('logs and skips when the baseline write fails', async () => {
    const { repos } = makeRepos([subscription()], { advanceFails: true });
    const { deps, errorLog } = harness({
      posts: [post({ id: '10' })],
      repos,
      channel: makeChannel(makeSend()),
    });

    await expect(runFeedPass(deps, false)).resolves.toBeUndefined();
    expect(errorLog).toHaveBeenCalledTimes(1);
  });
});

describe('runFeedPass — forwarding', () => {
  it('forwards new posts oldest-first and advances the cursor to the last one', async () => {
    const send = makeSend();
    const sub = subscription({ last_seen_id: '10', last_seen_timestamp: 100 });
    const { repos, cursorOf } = makeRepos([sub]);
    const { deps } = harness({
      posts: [post({ id: '30' }), post({ id: '20' })],
      repos,
      channel: makeChannel(send),
    });

    const usage = { record: vi.fn(), recordMessage: vi.fn() };
    await runFeedPass({ ...deps, usage }, false);

    expect(send).toHaveBeenCalledTimes(2);
    expect(usage.record.mock.calls).toEqual([
      [GUILD, 'feed:post:fake'],
      [GUILD, 'feed:post:fake'],
    ]);
    const sent = send.mock.calls.map((c) => c[0].content);
    expect(sent[0]).toContain('/20');
    expect(sent[1]).toContain('/30');
    expect(cursorOf(sub)?.id).toBe('30');
  });

  it('applies each subscription’s own filter to the shared page', async () => {
    const photoSend = makeSend();
    const videoSend = makeSend();
    const photoSub = subscription({
      filter: { media: 'photo_only' },
      last_seen_id: '5',
      last_seen_timestamp: 50,
    });
    const videoSub = subscription({
      channel_id: 'channel-2',
      filter: { media: 'video_only' },
      last_seen_id: '5',
      last_seen_timestamp: 50,
    });
    const { repos } = makeRepos([photoSub, videoSub]);
    const { deps } = harness({
      posts: [
        post({ id: '10', media: [PHOTO] }),
        post({ id: '11', media: [{ kind: 'video', url: 'https://cdn.invalid/a.mp4' }] }),
      ],
      repos,
      channels: new Map([
        [CHANNEL, makeChannel(photoSend)],
        ['channel-2', makeChannel(videoSend)],
      ]),
    });

    await runFeedPass(deps, false);

    expect(photoSend.mock.calls.map((c) => c[0].content)).toHaveLength(1);
    expect(photoSend.mock.calls[0]?.[0].content).toContain('/10');
    expect(videoSend.mock.calls[0]?.[0].content).toContain('/11');
  });

  it('sends nothing and leaves the cursor alone when there is nothing new', async () => {
    const send = makeSend();
    const { repos, advanceCursor } = makeRepos([
      subscription({ last_seen_id: '30', last_seen_timestamp: 300 }),
    ]);
    const { deps } = harness({
      posts: [post({ id: '30' }), post({ id: '20' })],
      repos,
      channel: makeChannel(send),
    });

    await runFeedPass(deps, false);

    expect(send).not.toHaveBeenCalled();
    expect(advanceCursor).not.toHaveBeenCalled();
  });

  it('honours the per-pass cap, leaving the remainder for the next pass', async () => {
    const send = makeSend();
    const sub = subscription({ last_seen_id: '5', last_seen_timestamp: 50 });
    const { repos, cursorOf } = makeRepos([sub]);
    const { deps } = harness({
      posts: [post({ id: '10' }), post({ id: '20' }), post({ id: '30' })],
      repos,
      channel: makeChannel(send),
      maxPostsPerPoll: 2,
    });

    await runFeedPass(deps, false);

    expect(send).toHaveBeenCalledTimes(2);
    // The cursor stops at the last delivered post, so 30 is still pending.
    expect(cursorOf(sub)?.id).toBe('20');
  });
});

describe('runFeedPass — failure isolation', () => {
  const previewOf = (item: FeedPost): FeedPreview => ({
    kind: 'post',
    sourceUrl: item.url,
    post: {
      url: item.url,
      text: 'Post text',
      createdAt: item.createdTimestamp * 1000,
      author: {
        name: item.authorAccount,
        handle: item.authorAccount,
        url: `https://x.com/${item.authorAccount}`,
      },
      media: [{ kind: 'photo', url: 'https://cdn.example/photo.jpg' }],
      stats: {},
    },
  });

  it.each([0, 1])(
    'advances only over delivered custom cards when send %s fails',
    async (successfulSends) => {
      const send = makeSend();
      send.mockRejectedValue(new Error('Missing Permissions'));
      if (successfulSends === 1) send.mockResolvedValueOnce(undefined);
      const sub = subscription({ last_seen_id: '5', last_seen_timestamp: 50 });
      const { repos, cursorOf, advanceCursor } = makeRepos([sub]);
      const { deps, errorLog } = harness({
        posts: [post({ id: '10' }), post({ id: '20' })],
        repos,
        channel: makeChannel(send),
      });
      const platform = deps.platforms.get('fake')!;
      platform.buildPreview = vi.fn(async (item) => ok(previewOf(item)));

      await runFeedPass(deps, false);
      expect(cursorOf(sub)?.id).toBe(successfulSends === 0 ? undefined : '10');
      expect(advanceCursor).toHaveBeenCalledTimes(successfulSends);
      expect(send).toHaveBeenCalledTimes(successfulSends + 1);
      expect(errorLog).toHaveBeenCalledTimes(1);
    },
  );

  it('shares one preview read across destinations and prepares again on the next pass', async () => {
    const first = subscription({ last_seen_id: '5', last_seen_timestamp: 50 });
    const second = subscription({
      channel_id: 'channel-2',
      last_seen_id: '5',
      last_seen_timestamp: 50,
    });
    const { repos, cursorOf } = makeRepos([first, second]);
    const firstSend = makeSend().mockRejectedValue(new Error('Missing Permissions'));
    const secondSend = makeSend();
    const { deps } = harness({
      posts: [post({ id: '10' })],
      repos,
      channels: new Map([
        [CHANNEL, makeChannel(firstSend)],
        ['channel-2', makeChannel(secondSend)],
      ]),
    });
    const buildPreview = vi.fn(async (item: FeedPost) => ok(previewOf(item)));
    deps.platforms.get('fake')!.buildPreview = buildPreview;

    await runFeedPass(deps, false);
    expect(buildPreview).toHaveBeenCalledTimes(1);
    expect(cursorOf(first)).toBeUndefined();
    expect(cursorOf(second)?.id).toBe('10');
    const card = JSON.stringify(secondSend.mock.calls[0]?.[0].components);
    expect(secondSend.mock.calls[0]?.[0]).toHaveProperty('flags', MessageFlags.IsComponentsV2);
    expect(card).toContain('<https://fake.invalid/');
    expect(card).not.toContain('<<');

    firstSend.mockResolvedValue(undefined);
    await runFeedPass(deps, false);
    expect(buildPreview).toHaveBeenCalledTimes(2);
    expect(cursorOf(first)?.id).toBe('10');
    expect(secondSend).toHaveBeenCalledTimes(1);
  });

  it('delivers the existing proxy announcement when every preview source is unavailable', async () => {
    const send = makeSend();
    const sub = subscription({ last_seen_id: '5', last_seen_timestamp: 50 });
    const { repos, cursorOf } = makeRepos([sub]);
    const { deps } = harness({ posts: [post({ id: '10' })], repos, channel: makeChannel(send) });
    deps.platforms.get('fake')!.buildPreview = vi.fn(async () => ok(null));
    await runFeedPass(deps, false);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]?.[0].content).toContain('https://fake.invalid/10');
    expect(send.mock.calls[0]?.[0]).not.toHaveProperty('embeds');
    expect(cursorOf(sub)?.id).toBe('10');
  });

  it('advances the cursor to the last delivered post when a later send fails', async () => {
    const send = vi
      .fn<(payload: SendPayload) => Promise<undefined>>()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValue(new Error('Missing Permissions'));
    const sub = subscription({ last_seen_id: '5', last_seen_timestamp: 50 });
    const { repos, cursorOf } = makeRepos([sub]);
    const { deps, errorLog } = harness({
      posts: [post({ id: '10' }), post({ id: '20' })],
      repos,
      channel: makeChannel(send),
    });

    const usage = { record: vi.fn(), recordMessage: vi.fn() };
    await expect(runFeedPass({ ...deps, usage }, false)).resolves.toBeUndefined();

    // Only the delivered post counts.
    expect(usage.record).toHaveBeenCalledOnce();
    // 10 went out, 20 did not — the cursor must not step over 20, and
    // the failure must be visible rather than a feed that simply stopped.
    expect(cursorOf(sub)?.id).toBe('10');
    expect(errorLog).toHaveBeenCalledTimes(1);
  });

  it('leaves the cursor untouched when the very first send fails', async () => {
    const send = vi.fn(async () => {
      throw new Error('Missing Permissions');
    });
    const { repos, advanceCursor } = makeRepos([
      subscription({ last_seen_id: '5', last_seen_timestamp: 50 }),
    ]);
    const { deps } = harness({ posts: [post({ id: '10' })], repos, channel: makeChannel(send) });

    await expect(runFeedPass(deps, false)).resolves.toBeUndefined();
    expect(advanceCursor).not.toHaveBeenCalled();
  });

  it('scopes a send failure to the guild it happened in', async () => {
    const send = vi.fn(async () => {
      throw new Error('Missing Permissions');
    });
    const { repos } = makeRepos([subscription({ last_seen_id: '5', last_seen_timestamp: 50 })]);
    const { deps, logBindings } = harness({
      posts: [post({ id: '10' })],
      guilds: new Map([['g-scoped', repos]]),
      guildChannels: new Map([['g-scoped', new Map([[CHANNEL, makeChannel(send)]])]]),
    });

    await runFeedPass(deps, false);

    expect(logBindings).toContainEqual({ guildId: 'g-scoped' });
  });

  it('keeps polling later subscriptions after one throws', async () => {
    const send = vi
      .fn<(payload: SendPayload) => Promise<undefined>>()
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValue(undefined);
    const first = subscription({ last_seen_id: '5', last_seen_timestamp: 50 });
    const second = subscription({
      channel_id: 'channel-2',
      last_seen_id: '5',
      last_seen_timestamp: 50,
    });
    const { repos, cursorOf } = makeRepos([first, second]);
    const { deps } = harness({
      posts: [post({ id: '10' })],
      repos,
      channels: new Map([
        [CHANNEL, makeChannel(send)],
        ['channel-2', makeChannel(send)],
      ]),
    });

    await expect(runFeedPass(deps, false)).resolves.toBeUndefined();
    expect(cursorOf(first)).toBeUndefined();
    expect(cursorOf(second)?.id).toBe('10');
  });

  it('skips a guild that has no database', async () => {
    const { deps, fetchTimeline } = harness({ repos: undefined });
    await runFeedPass(deps, false);
    expect(fetchTimeline).not.toHaveBeenCalled();
  });

  it('skips a guild whose subscription read fails, and logs it', async () => {
    const { repos } = makeRepos([subscription()], { listFails: true });
    const { deps, fetchTimeline, errorLog } = harness({ repos, channel: makeChannel(makeSend()) });

    await expect(runFeedPass(deps, false)).resolves.toBeUndefined();
    expect(fetchTimeline).not.toHaveBeenCalled();
    expect(errorLog).toHaveBeenCalledTimes(1);
  });

  it('keeps polling other guilds after one guild’s subscription read fails', async () => {
    const send = makeSend();
    const healthy = makeRepos([subscription({ last_seen_id: '5', last_seen_timestamp: 50 })]);
    const { deps } = harness({
      posts: [post({ id: '10' })],
      guilds: new Map([
        ['g-broken', makeRepos([subscription()], { listFails: true }).repos],
        ['g-healthy', healthy.repos],
      ]),
      guildChannels: new Map([['g-healthy', new Map([[CHANNEL, makeChannel(send)]])]]),
    });

    await runFeedPass(deps, false);

    expect(send).toHaveBeenCalledTimes(1);
  });

  it('skips a subscription whose timeline read fails, leaving the cursor alone and logging it', async () => {
    const { repos, advanceCursor } = makeRepos([
      subscription({ last_seen_id: '5', last_seen_timestamp: 50 }),
    ]);
    const { deps, clock, errorLog, warnLog } = harness({
      fetchFails: true,
      repos,
      channel: makeChannel(makeSend()),
    });

    await expect(runFeedPass(deps, false)).resolves.toBeUndefined();
    expect(advanceCursor).not.toHaveBeenCalled();
    // A missing account is an upstream condition, not a bot error, and a
    // read that failed once is not yet worth a warning.
    expect(warnLog).not.toHaveBeenCalled();
    expect(errorLog).not.toHaveBeenCalled();

    clock.advance(REPORT_AFTER_MS);
    await runFeedPass(deps, false);
    expect(advanceCursor).not.toHaveBeenCalled();
    expect(warnLog).toHaveBeenCalledTimes(1);
    expect(errorLog).not.toHaveBeenCalled();
  });

  it('keeps polling other accounts after one account’s timeline read fails', async () => {
    const send = makeSend();
    const broken = subscription({ account: 'aaa', last_seen_id: '5', last_seen_timestamp: 50 });
    const healthy = subscription({
      account: 'bbb',
      channel_id: 'channel-2',
      last_seen_id: '5',
      last_seen_timestamp: 50,
    });
    const { repos } = makeRepos([broken, healthy]);
    const { deps, clock, fetchTimeline, errorLog, warnLog } = harness({
      posts: [post({ id: '10', authorAccount: 'bbb' })],
      repos,
      channels: new Map([
        [CHANNEL, makeChannel(makeSend())],
        ['channel-2', makeChannel(send)],
      ]),
    });
    const notFound = err(
      new FeedError({
        code: 'FEED_NOT_FOUND',
        messageKey: 'errors:feed.not_found',
        context: { operation: 'test' },
      }),
    );
    fetchTimeline.mockResolvedValueOnce(notFound);

    await runFeedPass(deps, false);

    expect(send).toHaveBeenCalledTimes(1);
    expect(errorLog).not.toHaveBeenCalled();

    clock.advance(REPORT_AFTER_MS);
    fetchTimeline.mockResolvedValueOnce(notFound);
    await runFeedPass(deps, false);

    expect(errorLog).not.toHaveBeenCalled();
    expect(warnLog).toHaveBeenCalledTimes(1);
    // The upstream failure must reach the log as itself, not as some
    // generic wrapper an operator cannot act on.
    expect(warnLog.mock.calls[0]?.[0]).toMatchObject({
      account: 'aaa',
      err: { code: 'FEED_NOT_FOUND' },
    });
  });

  it('keeps serving the other subscribers when one channel is unresolvable', async () => {
    const send = makeSend();
    const broken = subscription({ last_seen_id: '5', last_seen_timestamp: 50 });
    const working = subscription({
      channel_id: 'channel-2',
      last_seen_id: '5',
      last_seen_timestamp: 50,
    });
    const { repos, cursorOf } = makeRepos([broken, working]);
    const { deps, warnLog } = harness({
      posts: [post({ id: '10' })],
      repos,
      channels: new Map([['channel-2', makeChannel(send)]]),
    });

    await runFeedPass(deps, false);

    expect(warnLog).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(1);
    expect(cursorOf(working)?.id).toBe('10');
    expect(cursorOf(broken)).toBeUndefined();
  });

  it('warns once per guild rather than once per bot for an unconfigured platform', async () => {
    const a = makeRepos([subscription()]);
    const b = makeRepos([subscription()]);
    const { deps, warnLog } = harness({
      guilds: new Map([
        ['g-a', a.repos],
        ['g-b', b.repos],
      ]),
      registerFakePlatform: false,
    });

    await runFeedPass(deps, false);

    expect(warnLog).toHaveBeenCalledTimes(2);
    expect(warnLog.mock.calls.map((c) => (c[0] as { guildId: string }).guildId)).toEqual([
      'g-a',
      'g-b',
    ]);
  });

  it('does not let an unconfigured platform suppress a guild’s other subscriptions', async () => {
    const send = makeSend();
    const missing = subscription({ platform: 'missing' });
    const usable = subscription({
      channel_id: 'channel-2',
      last_seen_id: '5',
      last_seen_timestamp: 50,
    });
    const { repos } = makeRepos([missing, usable]);
    const { deps } = harness({
      posts: [post({ id: '10' })],
      repos,
      channels: new Map([['channel-2', makeChannel(send)]]),
    });

    await runFeedPass(deps, false);

    expect(send).toHaveBeenCalledTimes(1);
  });

  it('warns once per guild and platform when the platform is not configured', async () => {
    const { repos, advanceCursor } = makeRepos([
      subscription(),
      subscription({ channel_id: 'channel-2' }),
    ]);
    const { deps, warnLog } = harness({
      repos,
      channel: makeChannel(makeSend()),
      registerFakePlatform: false,
    });

    await expect(runFeedPass(deps, false)).resolves.toBeUndefined();
    expect(warnLog).toHaveBeenCalledTimes(1);
    expect(warnLog.mock.calls[0]?.[0]).toMatchObject({ guildId: GUILD, platform: 'fake' });
    expect(advanceCursor).not.toHaveBeenCalled();
  });

  it('warns and skips when the channel id no longer resolves', async () => {
    const { repos, advanceCursor, deleteWhere } = makeRepos([
      subscription({ last_seen_id: '5', last_seen_timestamp: 50 }),
    ]);
    const { deps, warnLog } = harness({
      posts: [post({ id: '10' })],
      repos,
      channels: new Map(),
    });

    await expect(runFeedPass(deps, false)).resolves.toBeUndefined();
    expect(warnLog).toHaveBeenCalledTimes(1);
    expect(advanceCursor).not.toHaveBeenCalled();
    // A missing channel is usually a transient permission loss, so the
    // subscription must survive it rather than be silently deleted.
    expect(deleteWhere).not.toHaveBeenCalled();
  });

  it('warns and skips a channel that resolves but is not sendable', async () => {
    const { repos, advanceCursor, deleteWhere } = makeRepos([
      subscription({ last_seen_id: '5', last_seen_timestamp: 50 }),
    ]);
    const { deps, warnLog } = harness({
      posts: [post({ id: '10' })],
      repos,
      channel: makeChannel(makeSend(), false),
    });

    await expect(runFeedPass(deps, false)).resolves.toBeUndefined();
    expect(warnLog).toHaveBeenCalledTimes(1);
    expect(advanceCursor).not.toHaveBeenCalled();
    expect(deleteWhere).not.toHaveBeenCalled();
  });

  it('never delivers into a channel belonging to another guild', async () => {
    // Each guild owns its own database, so a stored channel id may only
    // ever address a channel of the guild that stored it — a global
    // channel lookup would leak one guild's feed into another's.
    const send = makeSend();
    const { repos, advanceCursor } = makeRepos([
      subscription({ last_seen_id: '5', last_seen_timestamp: 50 }),
    ]);
    const { deps, warnLog } = harness({
      posts: [post({ id: '10' })],
      guilds: new Map([['g-owner', repos]]),
      guildChannels: new Map([['g-other', new Map([[CHANNEL, makeChannel(send)]])]]),
    });

    await runFeedPass(deps, false);

    expect(send).not.toHaveBeenCalled();
    expect(advanceCursor).not.toHaveBeenCalled();
    expect(warnLog).toHaveBeenCalledTimes(1);
  });

  it('keeps polling other guilds when one guild’s repos lookup throws', async () => {
    const send = makeSend();
    const healthy = makeRepos([subscription({ last_seen_id: '5', last_seen_timestamp: 50 })]);
    const { deps, errorLog } = harness({
      posts: [post({ id: '10' })],
      guilds: new Map([
        ['g-broken', healthy.repos],
        ['g-healthy', healthy.repos],
      ]),
      guildChannels: new Map([['g-healthy', new Map([[CHANNEL, makeChannel(send)]])]]),
      throwForGuild: 'g-broken',
    });

    await expect(runFeedPass(deps, false)).resolves.toBeUndefined();
    expect(send).toHaveBeenCalledTimes(1);
    expect(errorLog).toHaveBeenCalledTimes(1);
  });

  it('keeps polling later groups when one platform read rejects', async () => {
    // A platform promises to put every failure on the Err rail, but it
    // is an injected seam: one that rejects must cost its own group only.
    const send = makeSend();
    const first = subscription({ account: 'aaa', last_seen_id: '5', last_seen_timestamp: 50 });
    const second = subscription({ account: 'bbb', last_seen_id: '5', last_seen_timestamp: 50 });
    const { repos } = makeRepos([first, second]);
    const { deps, fetchTimeline, errorLog } = harness({
      posts: [post({ id: '10', authorAccount: 'bbb' })],
      repos,
      channel: makeChannel(send),
    });
    fetchTimeline.mockRejectedValueOnce(new Error('socket hang up'));

    await expect(runFeedPass(deps, false)).resolves.toBeUndefined();
    expect(fetchTimeline).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenCalledTimes(1);
    expect(errorLog).toHaveBeenCalledTimes(1);
  });

  it('names the affected guilds and account when a shared upstream read fails', async () => {
    // The read serves several guilds at once, so the error carries no
    // single guild id; without this binding an operator could not tell
    // whose feed went quiet or which subscription to correct.
    const a = makeRepos([subscription({ last_seen_id: '5', last_seen_timestamp: 50 })]);
    const b = makeRepos([subscription({ last_seen_id: '5', last_seen_timestamp: 50 })]);
    const { deps, clock, warnLog } = harness({
      fetchFails: true,
      guilds: new Map([
        ['g-a', a.repos],
        ['g-b', b.repos],
      ]),
    });

    await runFeedPass(deps, false);
    clock.advance(REPORT_AFTER_MS);
    await runFeedPass(deps, false);

    expect(warnLog).toHaveBeenCalledWith(
      expect.objectContaining({
        component: 'social-feed',
        guildIds: ['g-a', 'g-b'],
        platform: 'fake',
        account: ACCOUNT,
      }),
      'social-feed: timeline fetch failing; retrying every poll',
    );
  });

  it('warns once while an account keeps failing past the report age, then logs one recovery line', async () => {
    const { repos } = makeRepos([subscription({ last_seen_id: '5', last_seen_timestamp: 50 })]);
    const notFound = new FeedError({
      code: 'FEED_NOT_FOUND',
      messageKey: 'errors:feed.not_found',
      messageParams: { platform: 'Fake', account: ACCOUNT, status: '404' },
      context: { operation: 'test' },
    });
    const { deps, clock, fetchTimeline, errorLog, warnLog } = harness({
      repos,
      channel: makeChannel(makeSend()),
    });
    const info = vi.spyOn(deps.logger, 'info');
    fetchTimeline
      .mockResolvedValueOnce(err(notFound))
      .mockResolvedValueOnce(err(notFound))
      .mockResolvedValueOnce(err(notFound));

    for (let pass = 0; pass < 4; pass += 1) {
      await runFeedPass(deps, false);
      clock.advance(REPORT_AFTER_MS);
    }

    expect(errorLog).not.toHaveBeenCalled();
    expect(warnLog).toHaveBeenCalledTimes(1);
    expect(warnLog.mock.calls[0]?.[0]).toMatchObject({ failure: 'FEED_NOT_FOUND 404' });
    expect(info).toHaveBeenCalledWith(
      expect.objectContaining({ account: ACCOUNT, failures: 3 }),
      'social-feed: timeline fetch recovered',
    );
  });

  it('keeps a non-transient upstream failure at error level', async () => {
    const { repos } = makeRepos([subscription({ last_seen_id: '5', last_seen_timestamp: 50 })]);
    const { deps, fetchTimeline, errorLog, warnLog } = harness({ repos });
    fetchTimeline.mockResolvedValueOnce(
      err(
        new FeedError({
          code: 'FEED_INVALID_ACCOUNT',
          messageKey: 'errors:feed.invalid_account',
          context: { operation: 'test' },
        }),
      ),
    );

    await runFeedPass(deps, false);

    expect(warnLog).not.toHaveBeenCalled();
    expect(errorLog).toHaveBeenCalledWith(
      expect.objectContaining({ component: 'social-feed', account: ACCOUNT }),
      'social-feed: timeline fetch failed unexpectedly',
    );
  });

  it('survives a cursor write failure after a successful send', async () => {
    const send = makeSend();
    const { repos } = makeRepos([subscription({ last_seen_id: '5', last_seen_timestamp: 50 })], {
      advanceFails: true,
    });
    const { deps, errorLog } = harness({
      posts: [post({ id: '10' })],
      repos,
      channel: makeChannel(send),
    });

    await expect(runFeedPass(deps, false)).resolves.toBeUndefined();
    expect(send).toHaveBeenCalledTimes(1);
    expect(errorLog).toHaveBeenCalledTimes(1);
  });
});

describe('runFeedPass — cursor-aware forum sources', () => {
  const source = { supportsCursorPagination: true, subscriptionScope: 'source' } as const;

  it('passes the oldest seeded cursor and batch cap even during a full sweep', async () => {
    const a = subscription({ last_seen_id: '5', last_seen_timestamp: 50 });
    const b = subscription({
      last_seen_id: '15',
      last_seen_timestamp: 150,
      channel_id: 'channel-2',
    });
    const { repos } = makeRepos([a, b]);
    const { deps, fetchTimeline } = harness({
      repos,
      posts: [],
      platformOverrides: source,
      maxPostsPerPoll: 2,
    });
    await runFeedPass(deps, true);
    expect(fetchTimeline).toHaveBeenCalledWith(ACCOUNT, {
      sinceTimestamp: undefined,
      afterId: '5',
      limit: 2,
    });
  });

  it('moves past a completely filtered batch so a later matching topic is not starved', async () => {
    const sub = subscription({
      last_seen_id: '5',
      last_seen_timestamp: 50,
      filter: { media: 'any', keyword: 'release' },
    });
    const { repos, cursorOf } = makeRepos([sub]);
    const fetchTimeline = vi.fn(async (_account: string, options?: FeedTimelineFetchOptions) =>
      ok(
        options?.afterId === '5'
          ? [post({ id: '10', text: 'Other topic' }), post({ id: '11', text: 'Another topic' })]
          : [
              post({
                id: '12',
                text: 'Release notes',
                authorAccount: 'another-user',
                isReply: true,
              }),
            ],
      ),
    );
    const send = makeSend();
    const { deps } = harness({
      repos,
      channel: makeChannel(send),
      platformOverrides: { ...source, fetchTimeline },
    });
    await runFeedPass(deps, false);
    expect(send).not.toHaveBeenCalled();
    expect(cursorOf(sub)?.id).toBe('11');
    await runFeedPass(deps, false);
    expect(send).toHaveBeenCalledTimes(1);
    expect(cursorOf(sub)?.id).toBe('12');
    expect(fetchTimeline.mock.calls[1]?.[1]?.afterId).toBe('11');
  });

  it('never moves past a failed delivery, then resumes through trailing filtered records', async () => {
    const sub = subscription({
      last_seen_id: '5',
      last_seen_timestamp: 50,
      filter: { media: 'any', keyword: 'release' },
    });
    const { repos, cursorOf } = makeRepos([sub]);
    const send = makeSend()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('send failed'));
    const { deps } = harness({
      repos,
      channel: makeChannel(send),
      platformOverrides: source,
      posts: [
        post({ id: '10', text: 'Release first' }),
        post({ id: '11', text: 'Other' }),
        post({ id: '12', text: 'Release second' }),
        post({ id: '13', text: 'Other' }),
      ],
    });
    await runFeedPass(deps, false);
    expect(cursorOf(sub)?.id).toBe('10');
    await runFeedPass(deps, false);
    expect(cursorOf(sub)?.id).toBe('13');
    expect(send).toHaveBeenCalledTimes(3);
  });

  it('does not advance past remaining eligible records when the delivery cap is reached', async () => {
    const sub = subscription({
      last_seen_id: '5',
      last_seen_timestamp: 50,
      filter: { media: 'any', keyword: 'release' },
    });
    const { repos, cursorOf } = makeRepos([sub]);
    const send = makeSend();
    const { deps } = harness({
      repos,
      channel: makeChannel(send),
      platformOverrides: source,
      maxPostsPerPoll: 2,
      posts: [
        post({ id: '10', text: 'Release A' }),
        post({ id: '20', text: 'Release B' }),
        post({ id: '30', text: 'Release C' }),
        post({ id: '40', text: 'Other' }),
      ],
    });
    await runFeedPass(deps, false);
    expect(cursorOf(sub)?.id).toBe('20');
    await runFeedPass(deps, false);
    expect(cursorOf(sub)?.id).toBe('40');
    expect(send).toHaveBeenCalledTimes(3);
  });

  it('shares a separate current-head baseline for new members without skipping an existing backlog', async () => {
    const old = subscription({ last_seen_id: '5', last_seen_timestamp: 50 });
    const fresh = subscription({ channel_id: 'new-channel' });
    const another = subscription({ channel_id: 'another-channel' });
    const { repos, cursorOf } = makeRepos([old, fresh, another]);
    const fetchTimeline = vi.fn(async (_account: string, options?: FeedTimelineFetchOptions) =>
      ok([post({ id: options?.afterId === undefined ? '99' : '10' })]),
    );
    const send = makeSend();
    const { deps } = harness({
      repos,
      channel: makeChannel(send),
      platformOverrides: { ...source, fetchTimeline },
    });
    await runFeedPass(deps, false);
    expect(cursorOf(old)?.id).toBe('10');
    expect(cursorOf(fresh)?.id).toBe('99');
    expect(cursorOf(another)?.id).toBe('99');
    expect(send).toHaveBeenCalledTimes(1);
    expect(fetchTimeline).toHaveBeenCalledTimes(2);
  });

  it('keeps a new member unseeded if its separate head read fails', async () => {
    const old = subscription({ last_seen_id: '5', last_seen_timestamp: 50 });
    const fresh = subscription({ channel_id: 'new-channel' });
    const { repos, cursorOf } = makeRepos([old, fresh]);
    const failure = new FeedError({
      code: 'FEED_FETCH_FAILED',
      messageKey: 'errors:feed.fetch_failed',
      context: { operation: 'test' },
    });
    const fetchTimeline = vi
      .fn()
      .mockResolvedValueOnce(ok([post({ id: '10' })]))
      .mockResolvedValueOnce(err(failure));
    const { deps, errorLog, warnLog } = harness({
      repos,
      channel: makeChannel(makeSend()),
      platformOverrides: { ...source, fetchTimeline },
    });
    await runFeedPass(deps, false);
    expect(cursorOf(old)?.id).toBe('10');
    expect(cursorOf(fresh)).toBeUndefined();
    expect(errorLog).not.toHaveBeenCalled();
    expect(warnLog).toHaveBeenCalledWith(
      expect.objectContaining({ component: 'social-feed', err: failure }),
      'social-feed: baseline read failed; seeding on a later pass',
    );
  });

  it('retains pending matches when the destination is unavailable', async () => {
    const sub = subscription({ last_seen_id: '5', last_seen_timestamp: 50 });
    const { repos, advanceCursor } = makeRepos([sub]);
    const { deps } = harness({ repos, platformOverrides: source, posts: [post({ id: '10' })] });
    await runFeedPass(deps, false);
    expect(advanceCursor).not.toHaveBeenCalled();
  });
});

describe('runFeedPass — persistent snapshot tracking', () => {
  // The harness spreads these over the ordered fake, so its ID methods are replaced
  // with throwing ones to prove the snapshot path never reaches them.
  const platformOverrides: Partial<SnapshotFeedPlatform> &
    Pick<OrderedFeedPlatform, 'compareIds' | 'baselineIdAt'> = {
    trackingMode: 'snapshot',
    compareIds: () => {
      throw new Error('Opaque IDs must not be compared');
    },
    baselineIdAt: () => {
      throw new Error('Opaque IDs have no clock floor');
    },
  };
  const entry = (id: string, createdTimestamp: number, extra: Partial<FeedPost> = {}): FeedPost =>
    post({ id, createdTimestamp, ...extra });
  const seeded = (extra: Partial<FeedSubscriptionDoc> = {}): FeedSubscriptionDoc =>
    subscription({
      last_seen_id: 'known',
      last_seen_timestamp: 100,
      seen_ids: ['known'],
      ...extra,
    });

  it('seeds all current IDs without replay, including excluded records', async () => {
    const sub = subscription({ last_seen_id: 'legacy-cursor' });
    const store = makeRepos([sub]);
    const send = makeSend();
    const { deps } = harness({
      platformOverrides,
      repos: store.repos,
      channel: makeChannel(send),
      posts: [entry('z', 1), entry('a', 20), entry('deleted', 3, { isDeleted: true })],
    });
    await runFeedPass(deps, false);
    expect(send).not.toHaveBeenCalled();
    expect(store.seenOf(sub)).toEqual(['z', 'a', 'deleted']);
    expect(store.cursorOf(sub)).toEqual({ id: 'a', timestamp: 20 });
  });

  it('persists an empty initial snapshot and delivers its first future entry', async () => {
    const sub = subscription();
    const store = makeRepos([sub]);
    const send = makeSend();
    const { deps, fetchTimeline } = harness({
      platformOverrides,
      repos: store.repos,
      channel: makeChannel(send),
    });
    await runFeedPass(deps, false);
    expect(store.seenOf(sub)).toEqual([]);
    fetchTimeline.mockResolvedValue(ok([entry('first', 1)]));
    const usage = { record: vi.fn(), recordMessage: vi.fn() };
    await runFeedPass({ ...deps, usage }, false);
    expect(send).toHaveBeenCalledTimes(1);
    expect(usage.record).toHaveBeenCalledOnce();
    expect(store.seenOf(sub)).toEqual(['first']);
  });

  it('delivers non-monotonic and delayed IDs oldest first with an ID tie break', async () => {
    const sub = seeded();
    const store = makeRepos([sub]);
    const send = makeSend();
    const { deps, fetchTimeline } = harness({
      platformOverrides: { ...platformOverrides, supportsCursorPagination: true },
      repos: store.repos,
      channel: makeChannel(send),
      posts: [entry('a', 30), entry('z', 10), entry('known', 200), entry('b', 30)],
    });
    await runFeedPass(deps, false);
    expect(
      send.mock.calls.map(
        ([payload]) => payload.content?.match(/https:\/\/fake\.invalid\/([^"}]+)/)?.[1],
      ),
    ).toEqual(['z', 'a', 'b']);
    expect(fetchTimeline).toHaveBeenCalledWith(ACCOUNT, undefined);
    expect(store.cursorOf(sub)).toEqual({ id: 'b', timestamp: 30 });
  });

  it('ignores reordered and edited entries after process restart', async () => {
    const sub = seeded();
    const firstStore = makeRepos([sub]);
    const first = harness({
      platformOverrides,
      repos: firstStore.repos,
      channel: makeChannel(makeSend()),
      posts: [entry('new', 1)],
    });
    await runFeedPass(first.deps, false);
    const restarted = makeRepos([{ ...sub, seen_ids: [...(firstStore.seenOf(sub) ?? [])] }]);
    const send = makeSend();
    const next = harness({
      platformOverrides,
      repos: restarted.repos,
      channel: makeChannel(send),
      posts: [entry('new', 999, { text: 'edited' }), entry('known', 1)],
    });
    await runFeedPass(next.deps, true);
    expect(send).not.toHaveBeenCalled();
  });

  it('shares one complete fetch but keeps each subscriber ledger independent', async () => {
    const first = seeded();
    const second = seeded({ channel_id: 'channel-2', seen_ids: ['known', 'new'] });
    const store = makeRepos([first, second]);
    const send = makeSend();
    const { deps, fetchTimeline } = harness({
      platformOverrides,
      repos: store.repos,
      channels: new Map([
        [CHANNEL, makeChannel(send)],
        ['channel-2', makeChannel(send)],
      ]),
      posts: [entry('new', 1)],
    });
    await runFeedPass(deps, false);
    expect(fetchTimeline).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(1);
    expect(store.seenOf(first)).toContain('new');
    expect(store.seenOf(second)).toContain('new');
  });

  it('preserves case-sensitive snapshot account keys', async () => {
    const store = makeRepos([
      seeded({ account: 'ChannelABC' }),
      seeded({ account: 'ChannelAbc', channel_id: 'channel-2' }),
    ]);
    const { deps, fetchTimeline } = harness({ platformOverrides, repos: store.repos });
    await runFeedPass(deps, false);
    expect(fetchTimeline.mock.calls.map(([account]) => account)).toEqual([
      'ChannelABC',
      'ChannelAbc',
    ]);
  });

  it('caps delivery without processing unsent matches and later drains the remainder', async () => {
    const sub = seeded();
    const store = makeRepos([sub]);
    const send = makeSend();
    const { deps } = harness({
      platformOverrides,
      repos: store.repos,
      channel: makeChannel(send),
      maxPostsPerPoll: 1,
      posts: [entry('a', 20), entry('z', 10), entry('excluded', 30, { isDeleted: true })],
    });
    await runFeedPass(deps, false);
    expect(store.seenOf(sub)).toEqual(expect.arrayContaining(['known', 'z', 'excluded']));
    expect(store.seenOf(sub)).not.toContain('a');
    await runFeedPass(deps, false);
    expect(send).toHaveBeenCalledTimes(2);
    expect(store.seenOf(sub)).toContain('a');
  });

  it('records successful sends and exclusions when a later send fails, then retries pending', async () => {
    const sub = seeded();
    const store = makeRepos([sub]);
    const send = makeSend()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('send failed'));
    const { deps, errorLog } = harness({
      platformOverrides,
      repos: store.repos,
      channel: makeChannel(send),
      posts: [entry('a', 1), entry('b', 2), entry('skip', 3, { isReply: true })],
    });
    await runFeedPass(deps, false);
    expect(store.seenOf(sub)).toEqual(expect.arrayContaining(['a', 'skip']));
    expect(store.seenOf(sub)).not.toContain('b');
    expect(errorLog).toHaveBeenCalled();
    await runFeedPass(deps, false);
    expect(send).toHaveBeenCalledTimes(3);
    expect(store.seenOf(sub)).toContain('b');
  });

  it('records exclusions in finally even if the first send fails', async () => {
    const sub = seeded();
    const store = makeRepos([sub]);
    const send = makeSend().mockRejectedValue(new Error('send failed'));
    const { deps } = harness({
      platformOverrides,
      repos: store.repos,
      channel: makeChannel(send),
      posts: [entry('pending', 1), entry('skip', 2, { isDeleted: true })],
    });
    await runFeedPass(deps, false);
    expect(store.seenOf(sub)).toEqual(expect.arrayContaining(['known', 'skip']));
    expect(store.seenOf(sub)).not.toContain('pending');
  });

  it('keeps matching records pending when the channel is missing', async () => {
    const sub = seeded();
    const store = makeRepos([sub]);
    const { deps } = harness({
      platformOverrides,
      repos: store.repos,
      posts: [entry('pending', 1), entry('skip', 2, { isDeleted: true })],
    });
    await runFeedPass(deps, false);
    expect(store.seenOf(sub)).toContain('skip');
    expect(store.seenOf(sub)).not.toContain('pending');
  });

  it('stops delivery on a failed database update and preserves pending records', async () => {
    const sub = seeded();
    const store = makeRepos([sub], { advanceFails: true });
    const send = makeSend();
    const { deps, errorLog } = harness({
      platformOverrides,
      repos: store.repos,
      channel: makeChannel(send),
      posts: [entry('a', 1), entry('b', 2)],
    });
    await runFeedPass(deps, false);
    expect(send).toHaveBeenCalledTimes(1);
    expect(store.advanceCursor).toHaveBeenCalledTimes(1);
    expect(store.seenOf(sub)).toEqual(['known']);
    expect(errorLog).toHaveBeenCalled();
  });

  it('retains every current processed ID when older history fills the ledger', async () => {
    const sub = seeded({ seen_ids: Array.from({ length: 2000 }, (_, i) => `old-${i}`) });
    const store = makeRepos([sub]);
    const posts = Array.from({ length: 1000 }, (_, i) =>
      entry(i === 0 ? 'old-0' : `skip-${i}`, i, { isDeleted: true }),
    );
    const { deps } = harness({ platformOverrides, repos: store.repos, posts });
    await runFeedPass(deps, false);
    expect(store.seenOf(sub)).toHaveLength(2000);
    for (const post of posts) expect(store.seenOf(sub)).toContain(post.id);
    expect(store.seenOf(sub)).not.toContain('old-1');
  });

  it('fails an oversized snapshot explicitly before sending or updating its ledger', async () => {
    const sub = seeded();
    const store = makeRepos([sub]);
    const send = makeSend();
    const { deps, errorLog } = harness({
      platformOverrides,
      repos: store.repos,
      channel: makeChannel(send),
      posts: Array.from({ length: 1001 }, (_, i) => entry(`id-${i}`, i)),
    });
    await runFeedPass(deps, false);
    expect(send).not.toHaveBeenCalled();
    expect(store.advanceCursor).not.toHaveBeenCalled();
    expect(errorLog).toHaveBeenCalled();
  });
});
