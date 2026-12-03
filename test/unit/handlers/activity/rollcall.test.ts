/**
 * `/activity rollcall` refuses unusable input before posting anything and,
 * without a target option, opens the member/role form, whose submission is
 * checked again.
 */
import { Collection, ComponentType, MessageFlags } from 'discord.js';
import { describe, expect, it, vi } from 'vitest';

import RollCall from '../../../../src/handlers/commands/activity/actions/rollcall';
import rollcall_targets from '../../../../src/handlers/modals/rollcall_targets';
import { ok } from '../../../../src/core/result';
import { buildFakeBot } from '../../../fixtures/discord/bot-fake';
import { buildTextChannel } from '../../../fixtures/discord/channel-builder';
import { buildGuild } from '../../../fixtures/discord/guild-builder';
import {
  buildChatInputInteraction,
  buildModalSubmitInteraction,
  newInteractionSink,
} from '../../../fixtures/discord/interaction-builder';

const guild = () => {
  const built = buildGuild({
    id: '900000000000000001',
    // The caller cannot see c1, so an activity posted there stays hidden.
    channels: [buildTextChannel({ id: 'c1', permissionsBySubject: {} })],
  });
  // Role expansion fetches every member; this guild has none besides the cache.
  Object.assign(built.members, { fetch: async () => new Collection() });
  return built;
};

const fakeBot = (activityDoc?: unknown) =>
  buildFakeBot({
    getRepos: () => ({ activity: { findByActivityId: async () => ok(activityDoc) } }),
  }).bot;

const run = async (options: Record<string, string>, activityDoc?: unknown) => {
  const send = vi.fn();
  const channel = { id: 'c9', isSendable: () => true, send };
  const sink = newInteractionSink();
  const interaction = buildChatInputInteraction({
    userId: 'caller',
    guild: guild(),
    channel,
    options,
    sink,
  });
  await new RollCall().execute(interaction, fakeBot(activityDoc));
  return { send, sink, content: sink.editReplies[0]?.content };
};

const modalId = (modal: unknown): string =>
  (modal as { toJSON: () => { custom_id: string } }).toJSON().custom_id;

const submit = async (
  customId: string,
  selects: Record<string, { type: number; values: string[] }>,
) => {
  const send = vi.fn();
  const sink = newInteractionSink();
  await new rollcall_targets().execute(
    buildModalSubmitInteraction({
      customId,
      userId: 'caller',
      guild: guild(),
      channel: { id: 'c9', isSendable: () => true, send } as never,
      selects,
      sink,
    }),
    fakeBot(),
  );
  return { send, sink, content: sink.editReplies[0]?.content };
};

describe('/activity rollcall', () => {
  it('opens the member and role form when no target is named', async () => {
    const { sink, send } = await run({});
    expect(sink.modals.map(modalId)).toEqual(['rollcall_targets|-']);
    expect(send).not.toHaveBeenCalled();
  });

  it('carries the deadline into the form', async () => {
    const { sink } = await run({ deadline: '10m' });
    expect(sink.modals.map(modalId)).toEqual(['rollcall_targets|600']);
  });

  it('refuses a deadline outside 1 minute to 1 day privately, before any form', async () => {
    const { sink, send } = await run({ user: '1', deadline: '2d' });
    expect(sink.replies).toEqual([
      { content: 'replies:roll_call.invalid_deadline', flags: MessageFlags.Ephemeral },
    ]);
    expect(sink.modals).toEqual([]);
    expect(send).not.toHaveBeenCalled();
  });

  it('does not reveal an activity in a channel the caller cannot see', async () => {
    const hidden = { activity_id: 'a1', channel_id: 'c1', participants: ['u1'], status: 'open' };
    const { content, send, sink } = await run({ activity: 'a1' }, hidden);
    expect(sink.defers).toEqual([{ flags: MessageFlags.Ephemeral }]);
    expect(content).toBe('replies:roll_call.activity_not_found');
    expect(send).not.toHaveBeenCalled();
  });
});

describe('rollcall_targets form', () => {
  it('asks for someone when the form was left empty', async () => {
    const { content, send, sink } = await submit('rollcall_targets|-', {
      users: { type: ComponentType.UserSelect, values: [] },
      roles: { type: ComponentType.RoleSelect, values: [] },
    });
    expect(sink.defers).toEqual([{ flags: MessageFlags.Ephemeral }]);
    expect(content).toBe('replies:roll_call.missing_target');
    expect(send).not.toHaveBeenCalled();
  });

  it.each([
    ['a forged component type', 'rollcall_targets|-', ComponentType.RoleSelect],
    ['a deadline past one day', 'rollcall_targets|90000', ComponentType.UserSelect],
    ['a malformed deadline', 'rollcall_targets|soon', ComponentType.UserSelect],
  ])('refuses %s', async (_label, customId, type) => {
    const { content, send } = await submit(customId, {
      users: { type, values: ['100000000000000001'] },
    });
    expect(content).toBe('replies:roll_call.invalid_form');
    expect(send).not.toHaveBeenCalled();
  });

  it('resolves the chosen roles, refusing @everyone', async () => {
    const { content, send } = await submit('rollcall_targets|600', {
      users: { type: ComponentType.UserSelect, values: [] },
      roles: { type: ComponentType.RoleSelect, values: ['900000000000000001'] },
    });
    expect(content).toBe('replies:roll_call.everyone_not_allowed');
    expect(send).not.toHaveBeenCalled();
  });
});
