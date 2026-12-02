/**
 * The `/thread manager list` panel: one private container per page of
 * delegated-manager assignments, paged in place by the `thread_managers`
 * buttons. The command's `page` option only picks the first page shown.
 */
import { ContainerBuilder, type Guild } from 'discord.js';
import type { BaseBot } from '@bot';

import { unwrap } from '@core/result';
import type { BoundTranslate } from '../core/i18n';
import { EMBED_COLORS } from '../infra/discord/presentation-colors';
import { pageControls, textBlock, v2Edit } from '../infra/discord/v2';
import type { ThreadModerationRepo } from '../persistence/repositories/thread-moderation.repo';
import { resolveManagedThread } from './thread-management-common';

const THREAD_MANAGERS_PAGE_SIZE = 20;

interface Assignment {
  readonly threadId: string;
  readonly userId: string;
}

/** The listed assignments, sorted by thread then user; `threadId` limits them to one thread. */
export const loadManagerAssignments = async (
  bot: BaseBot,
  repo: ThreadModerationRepo,
  guild: Guild,
  threadId: string | undefined,
): Promise<{ readonly threadId: string | undefined; readonly assignments: Assignment[] }> => {
  const thread = threadId === undefined ? undefined : await resolveManagedThread(guild, threadId);
  const assignments = thread
    ? unwrap(await repo.listManagers(bot.clientId, thread.id)).map((userId) => ({
        threadId: thread.id,
        userId,
      }))
    : [...unwrap(await repo.listGuildManagers(bot.clientId))];
  assignments.sort(
    (a, b) => a.threadId.localeCompare(b.threadId) || a.userId.localeCompare(b.userId),
  );
  return { threadId: thread?.id, assignments };
};

/** `thread_managers|<threadId or all>|<page>`, one-based. */
const encodeThreadManagersId = (threadId: string | undefined, page: number): string =>
  `thread_managers|${threadId ?? 'all'}|${page}`;
const ID = /^thread_managers\|(all|\d{17,20})\|([1-9]\d{0,4})$/u;
export const decodeThreadManagersId = (
  customId: string,
): { readonly threadId: string | undefined; readonly page: number } | undefined => {
  const match = ID.exec(customId);
  if (match === null) return undefined;
  return { threadId: match[1] === 'all' ? undefined : match[1], page: Number(match[2]) };
};

export const managerListPageCount = (count: number): number =>
  Math.max(1, Math.ceil(count / THREAD_MANAGERS_PAGE_SIZE));

/** One page, clamped into range, mentioning nobody. */
export const buildManagerListReply = (
  t: BoundTranslate,
  list: { readonly threadId: string | undefined; readonly assignments: readonly Assignment[] },
  requestedPage: number,
): ReturnType<typeof v2Edit> => {
  const { threadId, assignments } = list;
  const pages = managerListPageCount(assignments.length);
  const page = Math.min(pages, Math.max(1, requestedPage));
  const header = t(
    `replies:thread_moderation.manager_${threadId === undefined ? 'guild_' : ''}${assignments.length ? 'list' : 'empty'}`,
    { count: assignments.length, page, pages },
  );
  const rows = assignments
    .slice((page - 1) * THREAD_MANAGERS_PAGE_SIZE, page * THREAD_MANAGERS_PAGE_SIZE)
    .map(
      ({ threadId: thread, userId }) =>
        `${threadId === undefined ? `<#${thread}> — ` : ''}<@${userId}> (\`${userId}\`)`,
    );
  const container = new ContainerBuilder()
    .setAccentColor(EMBED_COLORS.info)
    .addTextDisplayComponents(textBlock(header), ...(rows.length ? [textBlock(...rows)] : []));
  // The disabled counter gets page 0, which the parser rejects, keeping IDs distinct.
  const controls = pageControls({
    page: page - 1,
    pageCount: pages,
    customId: (target) => encodeThreadManagersId(threadId, target < 0 ? 0 : target + 1),
  });
  if (controls !== undefined) container.addActionRowComponents(controls);
  return v2Edit([container]);
};
