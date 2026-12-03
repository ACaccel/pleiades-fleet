import { describe, expect, it, vi } from 'vitest';

import { err, ok } from '../../../../src/core/result';
import {
  relayAdminMessage,
  relayDmToTicket,
  relayReporterDm,
} from '../../../../src/application/bug-report/relay';
import { dmNotice } from '../../../../src/application/bug-report/views';
import { bindTranslator } from '../../../../src/core/i18n';
import { databaseErrorFrom } from '../../../../src/persistence/error-translator';
import { buildDeps, buildRepo, HUB, ticket } from './fakes';

const failure = () => databaseErrorFrom(new Error('down'), { operation: 'test' });

const adminMessage = (overrides: Record<string, unknown> = {}) => ({
  content: 'Fixed',
  author: { bot: false, displayName: 'Admin' },
  member: null as { displayName: string } | null,
  attachments: new Map(),
  channel: { id: 'thread-7', isThread: () => true, parentId: HUB.channelId },
  react: vi.fn(async () => undefined),
  ...overrides,
});

const dm = (overrides: Record<string, unknown> = {}) => ({
  id: 'dm-1',
  content: 'More details',
  guildId: null as string | null,
  author: { id: 'reporter', bot: false, displayName: 'Reporter' },
  attachments: new Map(),
  reference: undefined as { messageId: string } | undefined,
  channel: { messages: { fetch: vi.fn() } },
  reply: vi.fn(async (_options: unknown) => undefined),
  ...overrides,
});
const quotedMarker = (number: number) => ({
  author: { id: 'bot' },
  components: [
    dmNotice({ number, color: 0, title: 'Reply' }, (key, params) =>
      key.endsWith('ticket_marker') ? `#${String(params?.['number'])}` : key,
    ),
  ],
});
const quoting = (number: number) => {
  const message = dm({ reference: { messageId: 'bot-dm' } });
  message.channel.messages.fetch.mockResolvedValueOnce(quotedMarker(number));
  return message;
};

describe('admin replies that are not relayed', () => {
  it('ignores bots, other channels, other forums and a missing store', async () => {
    const repo = buildRepo();
    const { deps, send } = buildDeps(repo);
    await relayAdminMessage(deps, adminMessage({ author: { bot: true } }) as never);
    await relayAdminMessage(
      deps,
      adminMessage({ channel: { id: 'c', isThread: () => false } }) as never,
    );
    await relayAdminMessage(
      deps,
      adminMessage({
        channel: { id: 't', isThread: () => true, parentId: 'other-forum' },
      }) as never,
    );
    await relayAdminMessage({ ...deps, tickets: async () => undefined }, adminMessage() as never);
    expect(repo.findByThread).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('ignores posts without a ticket, of another bot or already closed', async () => {
    for (const found of [undefined, ticket({ bot_id: 'other' }), ticket({ status: 'closed' })]) {
      const repo = buildRepo();
      repo.findByThread.mockResolvedValueOnce(ok(found as never));
      const { deps, send } = buildDeps(repo);
      await relayAdminMessage(deps, adminMessage() as never);
      expect(send).not.toHaveBeenCalled();
    }
  });

  it('surfaces a failed ticket lookup', async () => {
    const repo = buildRepo();
    repo.findByThread.mockResolvedValueOnce(err(failure()) as never);
    await expect(
      relayAdminMessage(buildDeps(repo).deps, adminMessage() as never),
    ).rejects.toThrow();
  });

  it('names the admin by account name when they are not a guild member, and keeps a delivered ticket moving', async () => {
    const repo = buildRepo();
    const { deps, send } = buildDeps(repo);
    const message = adminMessage();
    await relayAdminMessage({ ...deps, translator: bindableTranslator() }, message as never);
    expect(JSON.stringify(send.mock.calls[0]?.[0])).toContain('Admin');
    expect(message.react).not.toHaveBeenCalled();
    expect(repo.setStatus).toHaveBeenCalledWith('bot', 7, 'in_progress');
  });
});

/** A translator that includes the parameters so the admin's name is visible. */
function bindableTranslator() {
  return {
    t: (key: string, params?: Record<string, unknown>) =>
      params === undefined ? key : `${key}:${JSON.stringify(params)}`,
    tStrict: (key: string) => key,
    listMissingKeys: () => ({ en: [], 'zh-TW': [] }),
  };
}

describe('relayDmToTicket', () => {
  const t = bindTranslator(bindableTranslator());

  it('refuses a closed ticket and a post that is gone or not a thread', async () => {
    const { deps, thread } = buildDeps(buildRepo());
    expect(
      await relayDmToTicket(deps, dm() as never, ticket({ status: 'closed' }) as never, t),
    ).toBe('closed');
    deps.client.channels.fetch = vi.fn(async () => {
      throw new Error('Unknown Channel');
    }) as never;
    expect(await relayDmToTicket(deps, dm() as never, ticket() as never, t)).toBe('failed');
    deps.client.channels.fetch = vi.fn(async () => ({ isThread: () => false })) as never;
    expect(await relayDmToTicket(deps, dm() as never, ticket() as never, t)).toBe('failed');
    expect(thread.send).not.toHaveBeenCalled();
  });

  it('treats a ticket that has no post yet as failed', async () => {
    const { deps, thread } = buildDeps(buildRepo());
    deps.client.channels.fetch = vi.fn(async (id: string) => {
      if (id === '') throw new Error('Invalid id');
      return thread;
    }) as never;
    expect(
      await relayDmToTicket(deps, dm() as never, ticket({ thread_id: undefined }) as never, t),
    ).toBe('failed');
    expect(await relayDmToTicket(deps, dm() as never, ticket() as never, t)).toBe('relayed');
    expect(thread.send).toHaveBeenCalledTimes(1);
  });
});

describe('reporter DMs that are not relayed', () => {
  it('ignores bots, server messages and a missing store', async () => {
    const repo = buildRepo();
    const { deps } = buildDeps(repo);
    const bot = dm({ author: { id: 'b', bot: true, displayName: 'Bot' } });
    const guild = dm({ guildId: 'g1' });
    await relayReporterDm(deps, bot as never);
    await relayReporterDm(deps, guild as never);
    const message = dm();
    await relayReporterDm({ ...deps, tickets: async () => undefined }, message as never);
    expect(repo.listOpenByReporter).not.toHaveBeenCalled();
    expect(bot.reply).not.toHaveBeenCalled();
    expect(guild.reply).not.toHaveBeenCalled();
    expect(message.reply).not.toHaveBeenCalled();
  });

  it('surfaces failed lookups', async () => {
    const quotedRepo = buildRepo();
    quotedRepo.findByNumber.mockResolvedValueOnce(err(failure()) as never);
    await expect(
      relayReporterDm(buildDeps(quotedRepo).deps, quoting(7) as never),
    ).rejects.toThrow();
    const listRepo = buildRepo();
    listRepo.listOpenByReporter.mockResolvedValueOnce(err(failure()) as never);
    await expect(relayReporterDm(buildDeps(listRepo).deps, dm() as never)).rejects.toThrow();
  });

  it('tells a reporter who quotes a ticket that is not theirs or does not exist', async () => {
    for (const found of [undefined, ticket({ reporter_id: 'someone-else' })]) {
      const repo = buildRepo();
      repo.findByNumber.mockResolvedValueOnce(ok(found as never));
      const { deps, thread } = buildDeps(repo);
      const message = quoting(7);
      await relayReporterDm(deps, message as never);
      expect(message.reply).toHaveBeenCalledWith(
        expect.objectContaining({ content: 'replies:bug_report.dm_unknown_ticket' }),
      );
      expect(thread.send).not.toHaveBeenCalled();
    }
  });

  it('ignores a quote the bot cannot fetch', async () => {
    const repo = buildRepo();
    const message = dm({ reference: { messageId: 'gone' } });
    message.channel.messages.fetch.mockRejectedValueOnce(new Error('Unknown Message'));
    await relayReporterDm(buildDeps(repo).deps, message as never);
    expect(repo.findByNumber).not.toHaveBeenCalled();
    expect(repo.listOpenByReporter).toHaveBeenCalled();
  });

  it('says the relay failed when the post is gone, for a quoted and for the only open ticket', async () => {
    const quotedRepo = buildRepo();
    const quoted = buildDeps(quotedRepo);
    quoted.deps.client.channels.fetch = vi.fn(async () => {
      throw new Error('Unknown Channel');
    }) as never;
    const quotedMessage = quoting(7);
    await relayReporterDm(quoted.deps, quotedMessage as never);
    expect(quotedMessage.reply).toHaveBeenCalledWith(
      expect.objectContaining({ content: 'replies:bug_report.dm_relay_failed' }),
    );

    const onlyRepo = buildRepo();
    onlyRepo.listOpenByReporter.mockResolvedValueOnce(ok([ticket()] as never[]));
    const only = buildDeps(onlyRepo);
    only.deps.client.channels.fetch = vi.fn(async () => null) as never;
    const message = dm();
    await relayReporterDm(only.deps, message as never);
    expect(message.reply).toHaveBeenCalledWith(
      expect.objectContaining({ content: 'replies:bug_report.dm_relay_failed' }),
    );
  });

  it('says a closed ticket is closed when it is the only one found', async () => {
    const repo = buildRepo();
    repo.listOpenByReporter.mockResolvedValueOnce(ok([ticket({ status: 'closed' })] as never[]));
    const message = dm();
    await relayReporterDm(buildDeps(repo).deps, message as never);
    expect(message.reply).toHaveBeenCalledWith(
      expect.objectContaining({ content: 'replies:bug_report.dm_ticket_closed' }),
    );
  });

  it('lists each open ticket in the picker with a label cut to the menu limit', async () => {
    const repo = buildRepo();
    repo.listOpenByReporter.mockResolvedValueOnce(
      ok([ticket({ title: 'x'.repeat(200) }), ticket({ number: 8, title: 'Another' })] as never[]),
    );
    const message = dm();
    await relayReporterDm(buildDeps(repo).deps, message as never);
    const reply = message.reply.mock.calls[0]?.[0] as {
      components: { toJSON(): { components: { options: { label: string; value: string }[] }[] } }[];
      allowedMentions: unknown;
    };
    const options = reply.components[0]!.toJSON().components[0]!.options;
    expect(options.map((option) => option.value)).toEqual(['7', '8']);
    expect(options[0]?.label).toHaveLength(100);
    expect(options[1]?.label).toBe('#8 Another');
    expect(reply.allowedMentions).toEqual({ parse: [] });
  });
});
