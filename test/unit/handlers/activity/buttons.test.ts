/**
 * The activity post's buttons: join refusals name their reason, a role
 * limit is enforced, and only the organizer or a manager may close.
 */
import { PermissionFlagsBits } from 'discord.js';
import { describe, expect, it, vi } from 'vitest';

import { startRollCall } from '../../../../src/application/roll-call/roll-call';

import ActivityButtons from '../../../../src/handlers/buttons/activity';
import { ok } from '../../../../src/core/result';
import { buildFakeBot } from '../../../fixtures/discord/bot-fake';
import { buildGuild } from '../../../fixtures/discord/guild-builder';
import {
  buildButtonInteraction,
  newInteractionSink,
} from '../../../fixtures/discord/interaction-builder';
import { buildGuildMember } from '../../../fixtures/discord/member-builder';
import { buildMessage } from '../../../fixtures/discord/message-builder';
import { CardRefreshCoalescer } from '../../../../src/core/scheduling';

vi.mock('../../../../src/application/roll-call/roll-call', () => ({
  startRollCall: vi.fn(async () => 'started'),
}));

const stored = (overrides: Record<string, unknown> = {}) => ({
  activity_id: 'a1',
  message_id: 'a1',
  channel_id: 'c1',
  title: 'Games',
  creator_id: 'creator',
  expired_at: Date.now() + 60_000,
  status: 'open',
  participants: ['u1'],
  attendance: [],
  ...overrides,
});

const run = async (
  action: string,
  doc: ReturnType<typeof stored>,
  { roles = [] as string[], joins = false, manager = false, userId = 'member' } = {},
) => {
  const activity = {
    findByActivityId: vi.fn(async () => ok(doc)),
    join: vi.fn(async () => ok(joins)),
    leave: vi.fn(async () => ok(false)),
    finish: vi.fn(async () => ok(true)),
  };
  const sink = newInteractionSink();
  const interaction = buildButtonInteraction({
    customId: `activity|${action}`,
    userId,
    guild: buildGuild({ id: 'g1' }),
    message: buildMessage({ id: 'a1' }),
    member: buildGuildMember({ id: userId, roleIds: roles }),
    memberPermissions: manager ? [PermissionFlagsBits.ManageEvents] : [],
    sink,
  });
  const { bot } = buildFakeBot({
    getRepos: () => ({ activity }),
    isAdmin: () => false,
    client: { guilds: { cache: new Map() } },
    guildRegistry: { getRepos: () => ({ activity }) },
    jobMap: new Map(),
    cardRefresher: new CardRefreshCoalescer(),
  });
  await new ActivityButtons().execute(interaction, bot);
  return { activity, sink, content: sink.editReplies[0]?.content };
};

describe('activity buttons', () => {
  it('refuses members without the required role before touching the list', async () => {
    const { activity, content } = await run('join', stored({ role_id: 'r1' }));
    expect(content).toBe('replies:activity.role_required');
    expect(activity.join).not.toHaveBeenCalled();
  });

  it('names why a join changed nothing', async () => {
    expect((await run('join', stored({ capacity: 1 }))).content).toBe('replies:activity.full');
    expect((await run('join', stored(), { userId: 'u1' })).content).toBe(
      'replies:activity.already_joined',
    );
    expect((await run('join', stored({ status: 'closed' }))).content).toBe(
      'replies:activity.not_open',
    );
  });

  it('lets only the organizer or a manager close sign-ups', async () => {
    const refused = await run('close', stored());
    expect(refused.content).toBe('replies:activity.manage_forbidden');
    expect(refused.activity.finish).not.toHaveBeenCalled();

    const organizer = await run('close', stored(), { userId: 'creator' });
    expect(organizer.activity.finish).toHaveBeenCalled();
    expect(organizer.content).toBe('replies:activity.closed');
  });

  it('answers every join of a burst at once and redraws the post once more after it', async () => {
    vi.useFakeTimers();
    try {
      const edit = vi.fn(async (_options: unknown) => undefined);
      const channel = {
        isSendable: () => true,
        messages: { fetch: vi.fn(async () => ({ edit })) },
      };
      const guild = { id: 'g1', channels: { cache: new Map([['c1', channel]]) } };
      const activity = {
        findByActivityId: vi.fn(async () => ok(stored())),
        join: vi.fn(async () => ok(true)),
      };
      const { bot } = buildFakeBot({
        getRepos: () => ({ activity }),
        client: { guilds: { cache: new Map([['g1', guild]]) }, channels: { fetch: vi.fn() } },
        guildRegistry: { getRepos: () => ({ activity }) },
        jobMap: new Map(),
        cardRefresher: new CardRefreshCoalescer(),
      });
      for (const userId of ['m1', 'm2', 'm3']) {
        const sink = newInteractionSink();
        await new ActivityButtons().execute(
          buildButtonInteraction({
            customId: 'activity|join',
            userId,
            guild: buildGuild({ id: 'g1' }),
            message: buildMessage({ id: 'a1' }),
            member: buildGuildMember({ id: userId }),
            sink,
          }),
          bot,
        );
        expect(sink.editReplies[0]?.content).toBe('replies:activity.joined');
      }
      await vi.advanceTimersByTimeAsync(0);
      expect(edit).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(3_000);
      expect(edit).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(edit).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('activity buttons: fuller flows', () => {
  interface PressOptions {
    readonly doc?: ReturnType<typeof stored> | undefined;
    readonly userId?: string;
    readonly roles?: string[];
    readonly noGuild?: boolean;
    readonly noRepos?: boolean;
    readonly manager?: boolean;
    readonly channel?: { isSendable: () => boolean; send: () => Promise<unknown> } | null;
    readonly activity?: Record<string, unknown>;
    readonly message?: boolean;
  }
  const press = async (action: string, options: PressOptions = {}) => {
    const { userId = 'member' } = options;
    const doc = 'doc' in options ? options.doc : stored();
    const activity = {
      findByActivityId: vi.fn(async () => ok(doc)),
      join: vi.fn(async () => ok(true)),
      leave: vi.fn(async () => ok(true)),
      finish: vi.fn(async () => ok(true)),
      ...options.activity,
    };
    const sink = newInteractionSink();
    const interaction = buildButtonInteraction({
      customId: action,
      userId,
      ...(options.noGuild ? { guildId: null } : { guild: buildGuild({ id: 'g1' }) }),
      message: buildMessage({ id: 'a1' }),
      member: buildGuildMember({ id: userId, roleIds: options.roles ?? [] }),
      memberPermissions: options.manager ? [PermissionFlagsBits.ManageEvents] : [],
      ...(options.channel === undefined ? {} : { channel: options.channel as never }),
      sink,
    });
    const { bot } = buildFakeBot({
      getRepos: () => (options.noRepos ? undefined : { activity }),
      isAdmin: () => false,
      personaName: 'Nijika',
      client: { guilds: { cache: new Map() } },
      guildRegistry: { getRepos: () => ({ activity }) },
      jobMap: new Map(),
      cardRefresher: new CardRefreshCoalescer(),
    });
    await new ActivityButtons().execute(interaction, bot);
    return { activity, sink, content: sink.editReplies[0]?.content, bot };
  };

  it('answers not found outside a guild, without repositories, or for an unknown post', async () => {
    expect((await press('activity|join', { noGuild: true })).content).toBe(
      'replies:activity.not_found',
    );
    expect((await press('activity|join', { noRepos: true })).content).toBe(
      'replies:activity.not_found',
    );
    expect((await press('activity|join', { doc: undefined })).content).toBe(
      'replies:activity.not_found',
    );
    expect((await press('activity|bogus')).content).toBe('replies:activity.not_found');
  });

  it('tells a page turn pressed outside a server that the list is gone', async () => {
    const sink = newInteractionSink();
    const { bot } = buildFakeBot({ getRepos: () => undefined });
    await new ActivityButtons().execute(
      buildButtonInteraction({
        customId: 'activity|page|1',
        guildId: null,
        message: buildMessage({ id: 'list' }),
        sink,
      }),
      bot,
    );
    expect(sink.deferUpdates).toHaveLength(1);
    expect(sink.editReplies[0]?.content).toBe('replies:activity.not_found');
  });

  it('tells a page turn in a server without a database that the list is gone', async () => {
    const sink = newInteractionSink();
    const { bot } = buildFakeBot({ getRepos: () => undefined });
    await new ActivityButtons().execute(
      buildButtonInteraction({
        customId: 'activity|page|0',
        guild: buildGuild({ id: 'g1' }),
        message: buildMessage({ id: 'list' }),
        sink,
      }),
      bot,
    );
    expect(sink.editReplies[0]?.content).toBe('replies:activity.not_found');
  });

  it('rethrows a failed activity lookup', async () => {
    const failure = new Error('lookup failed');
    const sink = newInteractionSink();
    const interaction = buildButtonInteraction({
      customId: 'activity|join',
      guild: buildGuild({ id: 'g1' }),
      message: buildMessage({ id: 'a1' }),
      sink,
    });
    const { bot } = buildFakeBot({
      getRepos: () => ({
        activity: { findByActivityId: async () => ({ ok: false, error: failure }) },
      }),
    });
    await expect(new ActivityButtons().execute(interaction, bot)).rejects.toBe(failure);
  });

  it('confirms a join with the activity title and joins with the pressing member', async () => {
    const { activity, content } = await press('activity|join', { userId: 'newcomer' });
    expect(activity.join).toHaveBeenCalledWith('a1', 'newcomer');
    expect(content).toBe('replies:activity.joined');
  });

  it('admits a member who holds the required role', async () => {
    const { activity, content } = await press('activity|join', {
      doc: stored({ role_id: 'r1' }),
      roles: ['r1'],
    });
    expect(activity.join).toHaveBeenCalledOnce();
    expect(content).toBe('replies:activity.joined');
  });

  it('rethrows a failed join write', async () => {
    const failure = new Error('write failed');
    await expect(
      press('activity|join', { activity: { join: async () => ({ ok: false, error: failure }) } }),
    ).rejects.toBe(failure);
  });

  it('treats a missing status as open when explaining a refused join', async () => {
    const { content } = await press('activity|join', {
      doc: stored({ status: undefined, capacity: 1 }),
      activity: { join: async () => ok(false) },
    });
    expect(content).toBe('replies:activity.full');
  });

  it('leaves an activity and names why a leave changed nothing', async () => {
    expect((await press('activity|leave', { userId: 'u1' })).content).toBe('replies:activity.left');
    const notJoined = await press('activity|leave', {
      activity: { leave: async () => ok(false) },
    });
    expect(notJoined.content).toBe('replies:activity.not_joined');
    const closed = await press('activity|leave', {
      doc: stored({ status: 'closed' }),
      activity: { leave: async () => ok(false) },
    });
    expect(closed.content).toBe('replies:activity.not_open');
    const defaulted = await press('activity|leave', {
      doc: stored({ status: undefined }),
      activity: { leave: async () => ok(false) },
    });
    expect(defaulted.content).toBe('replies:activity.not_joined');
  });

  it('rethrows a failed leave write', async () => {
    const failure = new Error('write failed');
    await expect(
      press('activity|leave', { activity: { leave: async () => ({ ok: false, error: failure }) } }),
    ).rejects.toBe(failure);
  });

  it('reports a close that finds nothing open', async () => {
    const { content } = await press('activity|close', {
      manager: true,
      activity: { finish: async () => ok(false) },
    });
    expect(content).toBe('replies:activity.not_open');
  });

  describe('roll call', () => {
    const channel = { isSendable: () => true, send: async () => ({}) };

    it('is limited to people who manage the activity', async () => {
      const { content } = await press('activity|rollcall', { channel });
      expect(content).toBe('replies:activity.manage_forbidden');
      expect(startRollCall).not.toHaveBeenCalled();
    });

    it('needs participants and a channel it can post in', async () => {
      const empty = await press('activity|rollcall', {
        manager: true,
        channel,
        doc: stored({ participants: [] }),
      });
      expect(empty.content).toBe('replies:activity.no_participants');
      const unsendable = await press('activity|rollcall', {
        manager: true,
        channel: { isSendable: () => false, send: async () => ({}) },
      });
      expect(unsendable.content).toBe('replies:activity.no_participants');
      const missing = await press('activity|rollcall', { manager: true, channel: null });
      expect(missing.content).toBe('replies:activity.no_participants');
      expect(startRollCall).not.toHaveBeenCalled();
    });

    it('refuses more participants than a roll call can mention', async () => {
      const participants = Array.from({ length: 51 }, (_, i) => `u${i}`);
      const { content } = await press('activity|rollcall', {
        manager: true,
        channel,
        doc: stored({ participants }),
      });
      expect(content).toBe('replies:activity.too_many_to_call');
      expect(startRollCall).not.toHaveBeenCalled();
    });

    it('starts a roll call for the participants on behalf of the presser', async () => {
      const { content } = await press('activity|rollcall', {
        manager: true,
        channel,
        userId: 'organizer',
        doc: stored({ participants: ['u1', 'u2'] }),
      });
      expect(content).toBe('replies:activity.roll_call_started');
      expect(startRollCall).toHaveBeenCalledExactlyOnceWith(
        expect.anything(),
        expect.objectContaining({
          creatorId: 'organizer',
          targets: ['u1', 'u2'],
          persona: 'Nijika',
          activityId: 'a1',
          channel,
        }),
      );
    });
  });
});
