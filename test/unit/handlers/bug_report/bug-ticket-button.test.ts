import { MessageFlags } from 'discord.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import BugTicketButton from '../../../../src/handlers/buttons/bug_ticket';
import { setTicketClosed, ticketRepo } from '../../../../src/application/bug-report/tickets';
import { err, ok } from '../../../../src/core/result';
import { databaseErrorFrom } from '../../../../src/persistence/error-translator';
import { buildFakeBot } from '../../../fixtures/discord/bot-fake';
import {
  buildButtonInteraction,
  newInteractionSink,
} from '../../../fixtures/discord/interaction-builder';

vi.mock('../../../../src/application/bug-report/tickets', async (importOriginal) => ({
  ...((await importOriginal()) as Record<string, unknown>),
  ticketRepo: vi.fn(),
  setTicketClosed: vi.fn(),
}));

const HUB = { guildId: '100000000000000001', channelId: '100000000000000002' };
const ticketRepoMock = vi.mocked(ticketRepo);
const setTicketClosedMock = vi.mocked(setTicketClosed);

beforeEach(() => {
  ticketRepoMock.mockReset();
  setTicketClosedMock.mockReset();
});

const ticket = (overrides: Record<string, unknown> = {}) => ({
  bot_id: 'bot-1',
  number: 7,
  reporter_id: 'reporter',
  thread_id: 'thread-7',
  status: 'open',
  ...overrides,
});

interface PressInput {
  readonly action?: 'close' | 'reopen';
  readonly isThread?: boolean;
  readonly noChannel?: boolean;
  readonly found?: ReturnType<typeof ticket> | undefined;
  readonly findFails?: boolean;
  readonly store?: boolean;
  readonly changed?: boolean;
}

const press = async (input: PressInput = {}) => {
  const findByThread = vi.fn(async (_threadId: string) =>
    input.findFails === true
      ? err(databaseErrorFrom(new Error('boom'), { operation: 'test' }))
      : ok('found' in input ? input.found : ticket()),
  );
  ticketRepoMock.mockResolvedValue(input.store === false ? undefined : ({ findByThread } as never));
  setTicketClosedMock.mockResolvedValue(input.changed ?? true);
  const thread = { id: 'thread-7', isThread: () => input.isThread ?? true };
  const sink = newInteractionSink();
  const interaction = buildButtonInteraction({
    customId: `bug_ticket|${input.action ?? 'close'}`,
    userId: 'admin',
    ...(input.noChannel ? {} : { channel: thread as never }),
    sink,
  });
  const { bot } = buildFakeBot({
    config: { bug_report: { hub: HUB } },
    personaName: 'Nijika',
    client: {},
    clientId: 'bot-1',
    connectionManager: undefined,
    isAdmin: (userId: string) => userId === 'admin',
  });
  await new BugTicketButton().execute(interaction, bot);
  return { sink, findByThread, thread };
};

describe('ticket buttons', () => {
  it('refuses anyone who is not a bot admin before touching the ticket', async () => {
    const sink = newInteractionSink();
    const interaction = buildButtonInteraction({
      customId: 'bug_ticket|close',
      userId: 'member',
      channel: { id: 'thread-7', isThread: () => true },
      sink,
    });
    const { bot } = buildFakeBot({ isAdmin: () => false });

    await new BugTicketButton().execute(interaction, bot);

    expect(sink.defers).toEqual([{ flags: MessageFlags.Ephemeral }]);
    expect(sink.editReplies).toEqual([{ content: 'replies:bug_report.admin_only' }]);
    expect(ticketRepoMock).not.toHaveBeenCalled();
  });

  it.each([
    ['a channel that is not a thread', { isThread: false }],
    ['an interaction without a channel', { noChannel: true }],
    ['a thread without a ticket', { found: undefined }],
    ["another bot's ticket", { found: ticket({ bot_id: 'bot-2' }) }],
    ['a bot without a ticket store', { store: false }],
  ])('answers %s as a missing ticket and changes nothing', async (_case, input: PressInput) => {
    const { sink } = await press(input);

    expect(sink.editReplies).toEqual([{ content: 'replies:bug_report.ticket_not_found' }]);
    expect(setTicketClosedMock).not.toHaveBeenCalled();
  });

  it('propagates a failed ticket lookup to the router', async () => {
    await expect(press({ findFails: true })).rejects.toMatchObject({ name: 'DatabaseError' });
    expect(setTicketClosedMock).not.toHaveBeenCalled();
  });

  it.each([
    ['close', true, 'ticket_closed'],
    ['reopen', false, 'ticket_reopened'],
  ] as const)('%ss the ticket as the pressing admin', async (action, close, reply) => {
    const found = ticket({ status: close ? 'open' : 'closed' });
    const { sink, findByThread, thread } = await press({ action, found });

    expect(findByThread).toHaveBeenCalledWith('thread-7');
    expect(setTicketClosedMock).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ botId: 'bot-1' }),
      thread,
      found,
      close,
      'admin',
      expect.any(Number),
    );
    expect(sink.editReplies).toEqual([{ content: `replies:bug_report.${reply}` }]);
  });

  it('says so when the ticket was already in the requested state', async () => {
    const { sink } = await press({ changed: false });

    expect(sink.editReplies).toEqual([{ content: 'replies:bug_report.ticket_unchanged' }]);
  });
});
