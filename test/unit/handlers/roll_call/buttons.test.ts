/**
 * The roll-call card's buttons answer privately: called members check
 * in, and only the caller or a manager may close it.
 */
import { MessageFlags, PermissionFlagsBits } from 'discord.js';
import { describe, expect, it, vi } from 'vitest';

import RollCallButtons from '../../../../src/handlers/buttons/roll_call';
import { ok } from '../../../../src/core/result';
import { buildFakeBot } from '../../../fixtures/discord/bot-fake';
import { buildGuild } from '../../../fixtures/discord/guild-builder';
import {
  buildButtonInteraction,
  newInteractionSink,
} from '../../../fixtures/discord/interaction-builder';
import { buildMessage } from '../../../fixtures/discord/message-builder';

const stored = {
  message_id: 'card',
  channel_id: 'c1',
  creator_id: 'caller',
  targets: ['u1'],
  present: [],
  closed: false,
};

const run = async (action: string, { userId = 'u1', manager = false, changed = true } = {}) => {
  const edit = vi.fn(async (_options: unknown) => undefined);
  const channel = { isSendable: () => true, messages: { fetch: vi.fn(async () => ({ edit })) } };
  const guild = { id: 'g1', channels: { cache: new Map([['c1', channel]]) } };
  const rollCall = {
    findByMessageId: vi.fn(async () => ok(stored)),
    checkIn: vi.fn(async () => ok(changed)),
    close: vi.fn(async () => ok(changed)),
  };
  const repos = { rollCall, activity: { addAttendance: vi.fn(async () => ok(true)) } };
  const sink = newInteractionSink();
  const { bot } = buildFakeBot({
    getRepos: () => repos,
    isAdmin: () => false,
    client: { guilds: { cache: new Map([['g1', guild]]) }, channels: { fetch: vi.fn() } },
    guildRegistry: { getRepos: () => repos },
    jobMap: new Map(),
  });
  await new RollCallButtons().execute(
    buildButtonInteraction({
      customId: `roll_call|${action}`,
      userId,
      guild: buildGuild({ id: 'g1' }),
      message: buildMessage({ id: 'card' }),
      memberPermissions: manager ? [PermissionFlagsBits.ManageEvents] : [],
      sink,
    }),
    bot,
  );
  return { sink, rollCall, edit, content: sink.editReplies[0]?.content };
};

describe('roll-call buttons', () => {
  it('checks a called member in privately and updates the card in place', async () => {
    const { sink, edit, content } = await run('checkin');

    expect(sink.defers).toEqual([{ flags: MessageFlags.Ephemeral }]);
    expect(content).toBe('replies:roll_call.check_in_checked_in');
    expect(edit).toHaveBeenCalledWith(
      expect.objectContaining({ content: '', flags: MessageFlags.IsComponentsV2 }),
    );
  });

  it('refuses to close for anyone but the caller or a manager', async () => {
    const refused = await run('close', { userId: 'member' });
    expect(refused.content).toBe('replies:roll_call.close_forbidden');
    expect(refused.rollCall.close).not.toHaveBeenCalled();

    const manager = await run('close', { userId: 'member', manager: true });
    expect(manager.content).toBe('replies:roll_call.closed');
    expect(manager.edit).toHaveBeenCalled();
  });
});
