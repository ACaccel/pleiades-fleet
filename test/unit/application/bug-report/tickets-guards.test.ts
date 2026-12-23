import { ChannelType } from 'discord.js';
import { describe, expect, it, vi } from 'vitest';

import { err } from '../../../../src/core/result';
import {
  createTicket,
  hubTicketStore,
  markInProgress,
  setTicketClosed,
  verifyHub,
} from '../../../../src/application/bug-report/tickets';
import { MongoBugTicketRepo } from '../../../../src/persistence/repositories/bug-ticket.repo';
import { databaseErrorFrom } from '../../../../src/persistence/error-translator';
import { spyLogger } from '../../../fixtures/runtime';
import { buildDeps, buildRepo, HUB, ticket } from './fakes';

const failure = () => databaseErrorFrom(new Error('down'), { operation: 'test' });
const args = {
  reporter: { id: 'reporter', displayAvatarURL: () => 'https://cdn.example/a.png' } as never,
  source: { guildId: 'g1', guildName: 'Guild', channelId: 'c1' },
  type: 'bug' as const,
  title: 'It broke',
  content: 'Steps...',
  now: 1_000_000,
};

describe('hubTicketStore', () => {
  it('has no store without MongoDB and opens the hub guild database otherwise', async () => {
    expect(await hubTicketStore(undefined, HUB.guildId)()).toBeUndefined();
    const getConnection = vi.fn(async (_guildId: string) => ({}) as never);
    const repo = await hubTicketStore({ getConnection }, HUB.guildId)();
    expect(repo).toBeInstanceOf(MongoBugTicketRepo);
    expect(getConnection).toHaveBeenCalledWith(HUB.guildId);
  });
});

describe('createTicket guards', () => {
  it('is unavailable without a store or a reachable forum', async () => {
    const { deps } = buildDeps(buildRepo());
    expect(await createTicket({ ...deps, tickets: async () => undefined }, args)).toEqual({
      status: 'unavailable',
    });
    const missing = buildDeps(buildRepo());
    missing.deps.client.channels.fetch = vi.fn(async () => {
      throw new Error('Unknown Channel');
    }) as never;
    expect(await createTicket(missing.deps, args)).toEqual({ status: 'unavailable' });
    const notForum = buildDeps(buildRepo());
    notForum.forum.type = ChannelType.GuildText as never;
    expect(await createTicket(notForum.deps, args)).toEqual({ status: 'unavailable' });
  });

  it.each([
    ['listing open tickets', 'listOpenByReporter'],
    ['reading the last report time', 'lastCreatedAt'],
    ['reserving the number', 'createNumbered'],
    ['linking the post', 'setThread'],
  ] as const)('surfaces a failure while %s', async (_name, method) => {
    const repo = buildRepo();
    (repo[method] as ReturnType<typeof vi.fn>).mockResolvedValueOnce(err(failure()));
    const { deps, forum } = buildDeps(repo);
    await expect(createTicket(deps, args)).rejects.toThrow();
    expect(forum.threads.create).toHaveBeenCalledTimes(method === 'setThread' ? 1 : 0);
  });

  it('opens a ticket without a source guild and tags only what the forum offers', async () => {
    const repo = buildRepo();
    const { deps, forum } = buildDeps(repo);
    const withoutTags = {
      ...deps,
      config: { hub: HUB, tags: { bug: 'Bug', open: 'Missing' } },
    };
    const outcome = await createTicket(withoutTags, { ...args, source: null });
    expect(outcome).toMatchObject({ status: 'created', number: 7 });
    expect(repo.createNumbered.mock.calls[0]?.[0]).not.toHaveProperty('source_guild_id');
    expect(forum.threads.create).toHaveBeenCalledWith(
      expect.objectContaining({ appliedTags: ['tag-bug'], name: '[Nijika] #7 It broke' }),
    );
    expect(withoutTags.logger.warn).toHaveBeenCalledWith(
      { tag: 'Missing' },
      'bug_report: configured forum tag not found',
    );
    const untagged = { ...deps, config: { hub: HUB, tags: {} } };
    await createTicket(untagged, args);
    expect(forum.threads.create).toHaveBeenLastCalledWith(
      expect.objectContaining({ appliedTags: [] }),
    );
  });

  it('truncates a long title to the thread name limit', async () => {
    const { deps, forum } = buildDeps(buildRepo());
    await createTicket(deps, { ...args, title: 'x'.repeat(300) });
    const created = forum.threads.create.mock.calls[0]?.[0] as { name: string };
    expect(created.name).toHaveLength(100);
    expect(created.name.startsWith('[Nijika] #7 xxx')).toBe(true);
  });
});

describe('markInProgress', () => {
  it('moves an open ticket on and swaps the status tag', async () => {
    const repo = buildRepo();
    const { deps, thread } = buildDeps(repo);
    thread.parent.availableTags = [
      { id: 'tag-bug', name: 'Bug' },
      { id: 'tag-progress', name: 'In progress' },
    ] as never;
    const configured = {
      ...deps,
      config: { hub: HUB, tags: { bug: 'Bug', in_progress: 'In progress' } },
    };
    await markInProgress(configured, thread as never, ticket() as never);
    expect(repo.setStatus).toHaveBeenCalledWith('bot', 7, 'in_progress');
    expect(thread.setAppliedTags).toHaveBeenCalledWith(['tag-bug', 'tag-progress']);
  });

  it('does nothing for a ticket that is no longer open', async () => {
    const repo = buildRepo();
    const { deps, thread } = buildDeps(repo);
    await markInProgress(deps, thread as never, ticket({ status: 'in_progress' }) as never);
    expect(repo.setStatus).not.toHaveBeenCalled();
    expect(thread.setAppliedTags).not.toHaveBeenCalled();
  });

  it('skips the write without a store but still retags, and surfaces a failed write', async () => {
    const { deps, thread } = buildDeps(buildRepo());
    await markInProgress(
      { ...deps, tickets: async () => undefined },
      thread as never,
      ticket() as never,
    );
    expect(thread.setAppliedTags).toHaveBeenCalledTimes(1);
    const repo = buildRepo();
    repo.setStatus.mockResolvedValueOnce(err(failure()) as never);
    const failing = buildDeps(repo);
    await expect(
      markInProgress(failing.deps, failing.thread as never, ticket() as never),
    ).rejects.toThrow();
    expect(failing.thread.setAppliedTags).not.toHaveBeenCalled();
  });

  it('leaves tags alone outside a forum post and logs a tag update that fails', async () => {
    const { deps, thread } = buildDeps(buildRepo());
    thread.parent.type = ChannelType.GuildText as never;
    await markInProgress(deps, thread as never, ticket() as never);
    expect(thread.setAppliedTags).not.toHaveBeenCalled();

    const failing = buildDeps(buildRepo());
    const logger = spyLogger();
    failing.thread.setAppliedTags.mockRejectedValueOnce(new Error('Missing Permissions'));
    await markInProgress({ ...failing.deps, logger }, failing.thread as never, ticket() as never);
    expect(logger.error).toHaveBeenCalledTimes(1);
  });
});

describe('setTicketClosed', () => {
  it('reopens a closed ticket, tells the reporter and unlocks the post', async () => {
    const repo = buildRepo();
    const { deps, thread, send } = buildDeps(repo);
    const closed = ticket({ status: 'closed' }) as never;
    expect(await setTicketClosed(deps, thread as never, closed, false, 'admin', 9)).toBe(true);
    expect(repo.setStatus).toHaveBeenCalledWith('bot', 7, 'in_progress', undefined);
    expect(thread.setArchived).toHaveBeenCalledWith(false);
    expect(thread.setLocked).toHaveBeenCalledWith(false);
    expect(JSON.stringify(send.mock.calls[0]?.[0])).toContain('dm_reopened');
    expect(await setTicketClosed(deps, thread as never, ticket() as never, false, 'admin', 9)).toBe(
      false,
    );
  });

  it('keeps going and logs each failure when locking or archiving the post fails', async () => {
    const built = buildDeps(buildRepo());
    const logger = spyLogger();
    built.thread.setLocked.mockRejectedValueOnce(new Error('Missing Permissions'));
    built.thread.setArchived.mockRejectedValueOnce(new Error('Missing Permissions'));
    expect(
      await setTicketClosed(
        { ...built.deps, logger },
        built.thread as never,
        ticket() as never,
        true,
        'admin',
        9,
      ),
    ).toBe(true);
    expect(built.send).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalledTimes(2);
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ component: 'bug-report', ticket: 7, action: 'lock' }),
      'bug-report: ticket post state change failed',
    );
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ component: 'bug-report', ticket: 7, action: 'archive' }),
      'bug-report: ticket post state change failed',
    );

    const reopen = buildDeps(buildRepo());
    const reopenLogger = spyLogger();
    reopen.thread.setArchived.mockRejectedValueOnce(new Error('Missing Permissions'));
    expect(
      await setTicketClosed(
        { ...reopen.deps, logger: reopenLogger },
        reopen.thread as never,
        ticket({ status: 'closed' }) as never,
        false,
        'admin',
        9,
      ),
    ).toBe(true);
    expect(reopen.thread.setLocked).toHaveBeenCalledWith(false);
    expect(reopenLogger.error).toHaveBeenCalledWith(
      expect.objectContaining({ component: 'bug-report', action: 'unarchive' }),
      'bug-report: ticket post state change failed',
    );
  });

  it('reports false without a store and surfaces a failed status write', async () => {
    const { deps, thread } = buildDeps(buildRepo());
    expect(
      await setTicketClosed(
        { ...deps, tickets: async () => undefined },
        thread as never,
        ticket() as never,
        true,
        'admin',
        9,
      ),
    ).toBe(false);
    const repo = buildRepo();
    repo.setStatus.mockResolvedValueOnce(err(failure()) as never);
    const failing = buildDeps(repo);
    await expect(
      setTicketClosed(failing.deps, failing.thread as never, ticket() as never, true, 'admin', 9),
    ).rejects.toThrow();
    expect(failing.thread.setLocked).not.toHaveBeenCalled();
  });
});

describe('verifyHub', () => {
  it('names an unreachable hub', async () => {
    const { deps, forum } = buildDeps(buildRepo());
    forum.type = ChannelType.GuildText as never;
    await expect(verifyHub(deps)).rejects.toThrow(
      `bug_report hub ${HUB.channelId} is not a reachable forum channel`,
    );
  });

  it('reports every permission as missing when the bot member cannot be fetched', async () => {
    const { deps, forum } = buildDeps(buildRepo());
    forum.guild.members.fetchMe.mockRejectedValueOnce(new Error('Unknown Member'));
    await expect(verifyHub(deps)).rejects.toThrow(
      /missing permissions: ViewChannel, SendMessages, SendMessagesInThreads, EmbedLinks, ManageThreads, AddReactions, ReadMessageHistory/,
    );
  });
});
