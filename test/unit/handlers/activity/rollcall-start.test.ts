/**
 * `/activity rollcall` once its input is valid: who gets called, the
 * deadline handed to the roll call, and the private answers when the
 * target list cannot be built.
 */
import { Collection } from 'discord.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { startRollCall } from '../../../../src/application/roll-call/roll-call';
import RollCall from '../../../../src/handlers/commands/activity/actions/rollcall';
import { err, ok } from '../../../../src/core/result';
import { databaseErrorFrom } from '../../../../src/persistence/error-translator';
import { buildFakeBot } from '../../../fixtures/discord/bot-fake';
import { buildTextChannel } from '../../../fixtures/discord/channel-builder';
import { buildGuild, buildGuildRoles } from '../../../fixtures/discord/guild-builder';
import {
  buildAutocompleteInteraction,
  buildChatInputInteraction,
  newInteractionSink,
} from '../../../fixtures/discord/interaction-builder';
import { buildGuildMember } from '../../../fixtures/discord/member-builder';

vi.mock('../../../../src/application/roll-call/roll-call', () => ({
  startRollCall: vi.fn(async () => 'started'),
}));

const startRollCallMock = vi.mocked(startRollCall);

beforeEach(() => {
  startRollCallMock.mockReset();
  startRollCallMock.mockResolvedValue('started');
});

const activityDoc = (overrides: Record<string, unknown> = {}) => ({
  activity_id: 'a1',
  message_id: 'a1',
  title: 'Movie night',
  channel_id: 'visible',
  participants: ['u1', 'u2'],
  status: 'open',
  expired_at: 1000,
  ...overrides,
});

const buildTestGuild = (members: ReturnType<typeof buildGuildMember>[] = []) => {
  const guild = buildGuild({
    id: '900000000000000001',
    channels: [
      buildTextChannel({ id: 'visible' }),
      buildTextChannel({ id: 'hidden', permissionsBySubject: {} }),
    ],
    roles: buildGuildRoles({ roles: [{ id: 'role-1', name: 'Fans' }] }),
  });
  Object.assign(guild.members, {
    fetch: async () => new Collection(members.map((member) => [member.id, member])),
  });
  return guild;
};

interface RunInput {
  readonly options?: Record<string, string>;
  readonly docs?: unknown[];
  readonly findFails?: boolean;
  readonly noRepos?: boolean;
  readonly members?: ReturnType<typeof buildGuildMember>[];
  readonly sendable?: boolean;
}

const run = async (input: RunInput = {}) => {
  const docs = input.docs ?? [activityDoc()];
  const activity = {
    findByActivityId: vi.fn(async (id: string) =>
      input.findFails === true
        ? err(databaseErrorFrom(new Error('boom'), { operation: 'find' }))
        : ok(docs.find((doc) => (doc as { activity_id: string }).activity_id === id)),
    ),
  };
  const channel = { id: 'c9', isSendable: () => input.sendable ?? true, send: vi.fn() };
  const sink = newInteractionSink();
  const { bot } = buildFakeBot({
    getRepos: () => (input.noRepos ? undefined : { activity }),
    personaName: 'Nijika',
    guildRegistry: { getRepos: () => ({ activity }) },
    jobMap: new Map(),
  });
  await new RollCall().execute(
    buildChatInputInteraction({
      userId: 'caller',
      guild: buildTestGuild(input.members),
      channel,
      options: input.options ?? {},
      sink,
    }),
    bot,
  );
  return { sink, channel, content: sink.editReplies[0]?.content };
};

describe('/activity rollcall targets', () => {
  it("calls an activity's participants and links the roll call to the activity", async () => {
    const { content, channel } = await run({ options: { activity: 'a1' } });
    expect(content).toBe('replies:roll_call.sent');
    expect(startRollCallMock).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      expect.objectContaining({
        targets: ['u1', 'u2'],
        activityId: 'a1',
        creatorId: 'caller',
        persona: 'Nijika',
        channel,
      }),
    );
    expect(startRollCallMock.mock.calls[0]![1]).not.toHaveProperty('deadline');
  });

  it('turns the deadline option into an absolute deadline', async () => {
    vi.useFakeTimers({ now: 5_000_000 });
    try {
      await run({ options: { activity: 'a1', deadline: '10m' } });
    } finally {
      vi.useRealTimers();
    }
    expect(startRollCallMock.mock.calls[0]![1]).toMatchObject({ deadline: 5_000_000 + 600_000 });
  });

  it('calls one member by option', async () => {
    const { content } = await run({
      options: { user: 'u7' },
      members: [buildGuildMember({ id: 'u7' })],
    });
    expect(content).toBe('replies:roll_call.sent');
    const args = startRollCallMock.mock.calls[0]![1];
    expect(args.targets).toEqual(['u7']);
    expect(args).not.toHaveProperty('activityId');
  });

  it('calls the members of one role, skipping bots', async () => {
    const { content } = await run({
      options: { role: 'role-1' },
      members: [
        buildGuildMember({ id: 'b', displayName: 'Bee', roleIds: ['role-1'] }),
        buildGuildMember({ id: 'a', displayName: 'Ann', roleIds: ['role-1'] }),
        buildGuildMember({ id: 'bot', bot: true, roleIds: ['role-1'] }),
        buildGuildMember({ id: 'other', roleIds: [] }),
      ],
    });
    expect(content).toBe('replies:roll_call.sent');
    expect(startRollCallMock.mock.calls[0]![1].targets).toEqual(['a', 'b']);
  });

  it('says so when the member is not in the server', async () => {
    const { content } = await run({ options: { user: 'ghost' } });
    expect(content).toBe('replies:roll_call.user_not_found');
    expect(startRollCallMock).not.toHaveBeenCalled();
  });

  it.each([
    ['an activity that does not exist', { options: { activity: 'nope' } }],
    [
      'an activity in a channel the caller cannot see',
      {
        options: { activity: 'a1' },
        docs: [activityDoc({ channel_id: 'hidden' })],
      },
    ],
    ['a database that is not connected', { options: { activity: 'a1' }, noRepos: true }],
  ])('answers %s as not found', async (_name, input: RunInput) => {
    const { content } = await run(input);
    expect(content).toBe('replies:roll_call.activity_not_found');
    expect(startRollCallMock).not.toHaveBeenCalled();
  });

  it('refuses an activity nobody has joined', async () => {
    const { content } = await run({
      options: { activity: 'a1' },
      docs: [activityDoc({ participants: [] })],
    });
    expect(content).toBe('replies:roll_call.no_participants');
    expect(startRollCallMock).not.toHaveBeenCalled();
  });

  it('refuses an activity with more participants than a roll call can call', async () => {
    const participants = Array.from({ length: 51 }, (_, i) => `u${i}`);
    const { content } = await run({
      options: { activity: 'a1' },
      docs: [activityDoc({ participants })],
    });
    expect(content).toBe('replies:roll_call.too_many_targets');
    expect(startRollCallMock).not.toHaveBeenCalled();
  });

  it('reports a missing database after resolving the targets', async () => {
    startRollCallMock.mockResolvedValue('no_db');
    const { content } = await run({ options: { activity: 'a1' } });
    expect(content).toBe('errors:db.not_found');
  });

  it('refuses to post where the bot cannot send', async () => {
    const { content } = await run({ options: { activity: 'a1' }, sendable: false });
    expect(content).toBe('errors:command.channel_not_found');
    expect(startRollCallMock).not.toHaveBeenCalled();
  });

  it('answers a failed activity lookup privately with a trace id', async () => {
    const { sink } = await run({ options: { activity: 'a1' }, findFails: true });
    expect(sink.editReplies[0]?.content).toMatch(/^replies:roll_call\.failed/);
    expect(startRollCallMock).not.toHaveBeenCalled();
  });
});

describe('/activity rollcall activity suggestions', () => {
  const suggest = async (
    docs: unknown[] | 'fail',
    focused = '',
    options: { noGuild?: boolean; noRepos?: boolean } = {},
  ) => {
    const { bot } = buildFakeBot({
      getRepos: () =>
        options.noRepos
          ? undefined
          : {
              activity: {
                listAll: async () =>
                  docs === 'fail'
                    ? err(databaseErrorFrom(new Error('boom'), { operation: 'list' }))
                    : ok(docs),
              },
            },
    });
    return new RollCall().autocomplete(
      buildAutocompleteInteraction({
        userId: 'caller',
        focused,
        ...(options.noGuild ? { guildId: null } : { guild: buildTestGuild() }),
      }),
      bot,
    );
  };

  it('offers visible, uncancelled activities matching the text, newest deadline first', async () => {
    const docs = [
      activityDoc({ activity_id: 'old', title: 'Movie old', expired_at: 1 }),
      activityDoc({ activity_id: 'new', title: 'MOVIE new', expired_at: 9 }),
      activityDoc({ activity_id: 'gone', title: 'Movie cancelled', status: 'cancelled' }),
      activityDoc({ activity_id: 'sec', title: 'Movie secret', channel_id: 'hidden' }),
      activityDoc({ activity_id: 'other', title: 'Karaoke' }),
    ];
    expect(await suggest(docs, 'movie')).toEqual([
      { name: 'MOVIE new', value: 'new' },
      { name: 'Movie old', value: 'old' },
    ]);
  });

  it.each([
    ['outside a server', [], { noGuild: true }],
    ['without a database', [], { noRepos: true }],
    ['when the list cannot be read', 'fail' as const, {}],
  ])('offers nothing %s', async (_name, docs, options) => {
    expect(await suggest(docs, '', options)).toEqual([]);
  });
});
