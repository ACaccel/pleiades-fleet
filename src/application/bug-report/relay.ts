/**
 * Two-way ticket relay: admins answer in the hub forum post and the bot
 * forwards it to the reporter's DMs; the reporter answers in DMs and the
 * bot forwards it to the post. All relayed text pings nobody.
 */
import {
  ActionRowBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  type Message,
} from 'discord.js';

import { EMBED_COLORS } from '../../infra/discord/presentation-colors';
import { v2Message } from '../../infra/discord/v2';
import { bindTranslator, withGuildContext, type BoundTranslate } from '../../core/i18n';
import type { BugTicketDoc } from '../../persistence/schemas/bug-ticket.schema';
import { logError } from '../../core/logger';
import {
  BUG_REPORT_COMPONENT,
  dmReporter,
  markInProgress,
  ticketNumberOfDm,
  ticketRepo,
  type BugReportDeps,
} from './tickets';
import { relayCard } from './views';
import { encodeId } from '../../infra/discord/custom-id';

/** Admin messages starting with this are internal notes and stay in the post. */
const INTERNAL_NOTE_PREFIX = '//';

/** Custom ID prefix of the "which ticket?" menu; the DM's message ID follows. */
const TICKET_PICK_MENU = 'bug_ticket_pick';

/** Forward an admin's message in a ticket post to the reporter. */
export const relayAdminMessage = async (deps: BugReportDeps, message: Message): Promise<void> => {
  const thread = message.channel;
  if (message.author.bot || !thread.isThread() || thread.parentId !== deps.config.hub.channelId)
    return;
  if (message.content.startsWith(INTERNAL_NOTE_PREFIX)) return;
  const repo = await ticketRepo(deps);
  const found = await repo?.findByThread(thread.id);
  if (found === undefined) return;
  if (!found.ok) throw found.error;
  const ticket = found.value;
  if (!ticket || ticket.bot_id !== deps.botId || ticket.status === 'closed') return;

  await withGuildContext(deps.translator, ticket.source_guild_id ?? undefined, async () => {
    const t = bindTranslator(deps.translator);
    const name = message.member?.displayName ?? message.author.displayName;
    const delivered = await dmReporter(
      deps,
      ticket.reporter_id,
      relayCard(
        message,
        {
          author: t('replies:bug_report.from_admin', { name, number: ticket.number }),
          color: EMBED_COLORS.info,
          markerFor: ticket.number,
        },
        t,
      ),
    );
    // Only a failure is marked; an unmarked reply reached the reporter.
    if (!delivered)
      await message.react('⚠️').catch((error: unknown) =>
        logError(deps.logger, deps.config.hub.guildId, error, {
          component: BUG_REPORT_COMPONENT,
          message: 'undelivered reply could not be marked',
          fields: { ticket: ticket.number },
        }),
      );
    else await markInProgress(deps, thread, ticket);
  });
};

/** Forward a reporter's DM into `ticket`'s post. */
export const relayDmToTicket = async (
  deps: BugReportDeps,
  dm: Message,
  ticket: BugTicketDoc,
  t: BoundTranslate,
): Promise<'relayed' | 'closed' | 'failed'> =>
  withGuildContext(deps.translator, ticket.source_guild_id ?? undefined, async () => {
    if (ticket.status === 'closed') return 'closed';
    const thread = await deps.client.channels.fetch(ticket.thread_id ?? '').catch(() => null);
    if (!thread?.isThread()) return 'failed';
    await thread.send(
      v2Message([
        relayCard(
          dm,
          {
            author: t('replies:bug_report.from_reporter', { name: dm.author.displayName }),
            color: EMBED_COLORS.warning,
          },
          t,
        ),
      ]),
    );
    return 'relayed';
  });

/** The ticket a DM replies to, by the ticket marker of the bot's DM it quotes. */
const quotedTicketNumber = async (
  deps: BugReportDeps,
  dm: Message,
): Promise<number | undefined> => {
  const quotedId = dm.reference?.messageId;
  if (quotedId === undefined) return undefined;
  const quoted = await dm.channel.messages.fetch(quotedId).catch(() => null);
  if (quoted === null || quoted.author.id !== deps.client.user?.id) return undefined;
  return ticketNumberOfDm(quoted);
};

/**
 * Route a reporter's DM: to the ticket it replies to, else to their only
 * open ticket, else ask which ticket with a menu.
 */
export const relayReporterDm = async (deps: BugReportDeps, dm: Message): Promise<void> => {
  if (dm.author.bot || dm.guildId !== null) return;
  const repo = await ticketRepo(deps);
  if (repo === undefined) return;
  const t = bindTranslator(deps.translator);
  const answer = (key: string, params?: Record<string, string | number>) =>
    dm.reply({ content: t(`replies:bug_report.${key}`, params), allowedMentions: { parse: [] } });

  const quoted = await quotedTicketNumber(deps, dm);
  if (quoted !== undefined) {
    const found = await repo.findByNumber(deps.botId, quoted);
    if (!found.ok) throw found.error;
    const ticket = found.value;
    if (!ticket || ticket.reporter_id !== dm.author.id)
      return void (await answer('dm_unknown_ticket'));
    await withGuildContext(deps.translator, ticket.source_guild_id ?? undefined, async () => {
      const outcome = await relayDmToTicket(deps, dm, ticket, t);
      if (outcome !== 'relayed')
        await answer(outcome === 'closed' ? 'dm_ticket_closed' : 'dm_relay_failed');
    });
    return;
  }

  const open = await repo.listOpenByReporter(deps.botId, dm.author.id);
  if (!open.ok) throw open.error;
  const [only, ...others] = open.value;
  if (only === undefined) return void (await answer('dm_no_ticket'));
  if (others.length === 0) {
    await withGuildContext(deps.translator, only.source_guild_id ?? undefined, async () => {
      const outcome = await relayDmToTicket(deps, dm, only, t);
      if (outcome !== 'relayed')
        await answer(outcome === 'closed' ? 'dm_ticket_closed' : 'dm_relay_failed');
    });
    return;
  }
  const menu = new StringSelectMenuBuilder()
    .setCustomId(encodeId(TICKET_PICK_MENU, dm.id))
    .setPlaceholder(t('replies:bug_report.pick_placeholder'))
    .addOptions(
      open.value.map((ticket) =>
        new StringSelectMenuOptionBuilder()
          .setLabel(`#${String(ticket.number)} ${ticket.title}`.slice(0, 100))
          .setValue(String(ticket.number)),
      ),
    );
  await dm.reply({
    content: t('replies:bug_report.pick_prompt'),
    components: [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu)],
    allowedMentions: { parse: [] },
  });
};
