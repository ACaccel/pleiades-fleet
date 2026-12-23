import { MessageFlags } from 'discord.js';
import { describe, expect, it, vi } from 'vitest';

import { ok } from '../../../../src/core/result';
import { relayAdminMessage, relayReporterDm } from '../../../../src/application/bug-report/relay';
import { dmNotice, TICKET_MARKER_ID } from '../../../../src/application/bug-report/views';
import { spyLogger } from '../../../fixtures/runtime';
import { buildDeps, buildRepo, HUB, ticket } from './fakes';
import { GuildLocaleContext, type Translator } from '../../../../src/core/i18n';

/** The text displays of a sent V2 payload, flattened. */
const sentTexts = (payload: unknown): string[] => {
  const json = JSON.stringify(
    (payload as { components: { toJSON(): unknown }[] }).components.map((c) => c.toJSON()),
  );
  return [...json.matchAll(/"content":"((?:[^"\\]|\\.)*)"/g)].map((m) => JSON.parse(`"${m[1]}"`));
};

const adminMessage = (content: string) => ({
  content,
  author: { bot: false, displayName: 'Admin' },
  member: { displayName: 'Admin' },
  attachments: new Map(),
  channel: { id: 'thread-7', isThread: () => true, parentId: HUB.channelId },
  react: vi.fn(async () => undefined),
});

const dm = (overrides: Record<string, unknown> = {}) => ({
  id: 'dm-1',
  content: 'More details',
  guildId: null,
  author: { id: 'reporter', bot: false, displayName: 'Reporter' },
  attachments: new Map(),
  reference: undefined as { messageId: string } | undefined,
  channel: { messages: { fetch: vi.fn() } },
  reply: vi.fn(async (_options: unknown) => undefined),
  react: vi.fn(async () => undefined),
  ...overrides,
});

describe('admin replies', () => {
  it('localizes reporter DMs using the ticket source guild instead of the hub guild', async () => {
    const repo = buildRepo();
    repo.findByThread.mockResolvedValueOnce(ok(ticket({ source_guild_id: 'source' }) as never));
    const { deps, send } = buildDeps(repo);
    const scope = new GuildLocaleContext((guildId) => ({
      language: guildId === 'source' ? 'en' : 'zh-TW',
      timeZone: 'UTC',
    }));
    const base: Translator = {
      t: (key, _params, locale) => `${locale}:${key}`,
      tStrict: (key) => key,
      listMissingKeys: () => ({ en: [], 'zh-TW': [] }),
    };
    await scope.run(HUB.guildId, () =>
      relayAdminMessage(
        { ...deps, translator: scope.translator(base) },
        adminMessage('Fixed') as never,
      ),
    );
    expect(sentTexts(send.mock.calls[0]?.[0])[0]).toBe(
      '**en:replies:bug_report.from_admin**\nFixed',
    );
  });
  it('forwards to the reporter, marks delivery and moves the ticket on', async () => {
    const repo = buildRepo();
    const { deps, send } = buildDeps(repo);
    const message = adminMessage('Fixed in the next release');

    await relayAdminMessage(deps, message as never);

    expect(send).toHaveBeenCalledOnce();
    const payload = send.mock.calls[0]?.[0] as { flags: number; allowedMentions: unknown };
    expect(payload.flags).toBe(MessageFlags.IsComponentsV2);
    expect(payload.allowedMentions).toEqual({ parse: [] });
    expect(sentTexts(payload)).toEqual([
      '**replies:bug_report.from_admin**\nFixed in the next release',
      '-# replies:bug_report.ticket_marker',
    ]);
    expect(JSON.stringify(payload)).toContain(`"id":${TICKET_MARKER_ID}`);
    // Delivery is the normal case; only a failure is marked.
    expect(message.react).not.toHaveBeenCalled();
    expect(repo.setStatus).toHaveBeenCalledWith('bot', 7, 'in_progress');
  });

  it('marks a reply that could not reach the reporter', async () => {
    const { deps } = buildDeps(buildRepo(), { dmFails: true });
    const message = adminMessage('Can you send logs?');

    await relayAdminMessage(deps, message as never);

    expect(message.react).toHaveBeenCalledWith('⚠️');
  });

  it('logs a failed mark on a reply that could not reach the reporter', async () => {
    const { deps } = buildDeps(buildRepo(), { dmFails: true });
    const logger = spyLogger();
    const message = adminMessage('Can you send logs?');
    message.react.mockRejectedValueOnce(new Error('Missing Permissions'));

    await relayAdminMessage({ ...deps, logger }, message as never);

    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ component: 'bug-report', ticket: 7 }),
      'bug-report: undelivered reply could not be marked',
    );
  });

  it('keeps // notes in the post', async () => {
    const { deps, send } = buildDeps(buildRepo());
    await relayAdminMessage(deps, adminMessage('// checking logs') as never);
    expect(send).not.toHaveBeenCalled();
  });
});

describe('reporter DMs', () => {
  it('goes to the only open ticket', async () => {
    const repo = buildRepo();
    repo.listOpenByReporter.mockResolvedValueOnce(ok([ticket()] as never[]));
    const { deps, thread } = buildDeps(repo);

    await relayReporterDm(deps, dm() as never);

    expect(thread.send).toHaveBeenCalledOnce();
    const payload = thread.send.mock.calls[0]?.[0] as unknown as {
      flags: number;
      allowedMentions: unknown;
    };
    expect(payload).toMatchObject({
      flags: MessageFlags.IsComponentsV2,
      allowedMentions: { parse: [] },
    });
    // The hub post needs no routing marker.
    expect(JSON.stringify(payload)).not.toContain(`"id":${TICKET_MARKER_ID}`);
  });

  it('asks which ticket when several are open', async () => {
    const repo = buildRepo();
    repo.listOpenByReporter.mockResolvedValueOnce(
      ok([ticket(), ticket({ number: 8, title: 'Another' })] as never[]),
    );
    const message = dm();

    await relayReporterDm(buildDeps(repo).deps, message as never);

    const reply = message.reply.mock.calls[0]?.[0] as { components: unknown[] };
    expect(reply.components).toHaveLength(1);
  });

  it('follows a reply to a V2 bot DM by its ticket marker', async () => {
    const repo = buildRepo();
    repo.findByNumber.mockResolvedValueOnce(ok(ticket({ number: 12 }) as never));
    const { deps, thread } = buildDeps(repo);
    const message = dm({ reference: { messageId: 'bot-dm' } });
    message.channel.messages.fetch.mockResolvedValueOnce({
      author: { id: 'bot' },
      embeds: [],
      components: [
        dmNotice({ number: 12, color: 0, title: 'Reply #99' }, (key, params) =>
          key.endsWith('ticket_marker') ? `#${String(params?.['number'])}` : key,
        ),
      ],
    });

    await relayReporterDm(deps, message as never);

    expect(repo.findByNumber).toHaveBeenCalledWith('bot', 12);
    expect(repo.listOpenByReporter).not.toHaveBeenCalled();
    expect(thread.send).toHaveBeenCalledOnce();
  });

  it('ignores a quoted message that the bot did not send', async () => {
    const repo = buildRepo();
    const message = dm({ reference: { messageId: 'other' } });
    message.channel.messages.fetch.mockResolvedValueOnce({
      author: { id: 'someone' },
      embeds: [{ title: '#3' }],
      components: [],
    });

    await relayReporterDm(buildDeps(repo).deps, message as never);

    expect(repo.findByNumber).not.toHaveBeenCalled();
    expect(repo.listOpenByReporter).toHaveBeenCalled();
  });

  it('refuses a reply to a closed ticket', async () => {
    const repo = buildRepo();
    repo.findByNumber.mockResolvedValueOnce(ok(ticket({ status: 'closed' }) as never));
    const message = dm({ reference: { messageId: 'bot-dm' } });
    message.channel.messages.fetch.mockResolvedValueOnce({
      author: { id: 'bot' },
      components: [
        dmNotice({ number: 7, color: 0, title: 'Closed' }, (key, params) =>
          key.endsWith('ticket_marker') ? `#${String(params?.['number'])}` : key,
        ),
      ],
    });

    await relayReporterDm(buildDeps(repo).deps, message as never);

    expect(repo.findByNumber).toHaveBeenCalledWith('bot', 7);
    expect(message.reply).toHaveBeenCalledWith(
      expect.objectContaining({ content: 'replies:bug_report.dm_ticket_closed' }),
    );
  });

  it('treats a quoted bot DM without a ticket marker like an unquoted DM', async () => {
    const repo = buildRepo();
    const message = dm({ reference: { messageId: 'bot-dm' } });
    message.channel.messages.fetch.mockResolvedValueOnce({
      author: { id: 'bot' },
      embeds: [{ author: { name: '#7 Admin Someone' } }],
      components: [],
    });

    await relayReporterDm(buildDeps(repo).deps, message as never);

    expect(repo.findByNumber).not.toHaveBeenCalled();
    expect(repo.listOpenByReporter).toHaveBeenCalled();
  });

  it('points a member without tickets at /bug_report', async () => {
    const message = dm();
    await relayReporterDm(buildDeps(buildRepo()).deps, message as never);
    expect(message.reply).toHaveBeenCalledWith(
      expect.objectContaining({ content: 'replies:bug_report.dm_no_ticket' }),
    );
  });
});
