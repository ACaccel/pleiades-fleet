/**
 * The activity post's buttons: join refusals name their reason, a role
 * limit is enforced, and only the organizer or a manager may close.
 */
import { PermissionFlagsBits } from 'discord.js';
import { describe, expect, it, vi } from 'vitest';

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
