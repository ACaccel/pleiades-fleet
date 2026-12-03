/** The `/db stats` reply. */
import { ContainerBuilder, escapeMarkdown } from 'discord.js';

import type { CollectionStatsEntry } from '../../../../application/db-inspect/service';
import type { BoundTranslate } from '../../../../core/i18n';
import { EMBED_COLORS } from '../../../../infra/discord/presentation-colors';
import { joinWithinLimit, textBlock } from '../../../../infra/discord/v2';

import { REPLY_TEXT_LIMIT, dbReply, formatBytes, formatCount, type DbReply } from './text';

export const buildStatsReply = (
  entries: readonly CollectionStatsEntry[],
  guild: string,
  t: BoundTranslate,
): DbReply => {
  const unregistered = t('replies:db_inspect.unregistered');
  const lines = entries.map((entry) =>
    t('replies:db_inspect.stats.line', {
      name: entry.registered ? entry.name : `${entry.name} (${unregistered})`,
      count: formatCount(entry.count),
      size: formatBytes(entry.storageSize),
      indexes: entry.indexCount,
    }),
  );
  const totalSize = entries.reduce((sum, entry) => sum + entry.storageSize + entry.indexSize, 0);
  const top = [
    `## ${t('replies:db_inspect.stats.title')}`,
    t('replies:db_inspect.guild', { guild: escapeMarkdown(guild) }),
    t('replies:db_inspect.stats.total', {
      collections: entries.length,
      size: formatBytes(totalSize),
    }),
  ].join('\n');
  const body =
    lines.length === 0
      ? t('replies:db_inspect.stats.empty')
      : joinWithinLimit(lines, {
          maxLength: REPLY_TEXT_LIMIT - top.length,
          more: (hidden) => `-# ${t('replies:db_inspect.stats.more', { count: hidden })}`,
        });
  return dbReply(
    new ContainerBuilder()
      .setAccentColor(EMBED_COLORS.info)
      .addTextDisplayComponents(textBlock(top), textBlock(body)),
  );
};
