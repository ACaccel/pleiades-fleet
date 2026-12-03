/** The `/db schema` reply: fields, indexes and the newest document in one container. */
import { AttachmentBuilder, ContainerBuilder, escapeMarkdown } from 'discord.js';

import { toJson } from '../../../../application/db-inspect/display';
import type { CollectionDescription } from '../../../../application/db-inspect/service';
import type { BoundTranslate } from '../../../../core/i18n';
import type { InspectField } from '../../../../persistence/inspect/catalog';
import { EMBED_COLORS } from '../../../../infra/discord/presentation-colors';
import { divider, joinWithinLimit, textBlock, v2TextLength } from '../../../../infra/discord/v2';

import {
  REPLY_TEXT_LIMIT,
  codeBlock,
  dbReply,
  formatCount,
  safeFileName,
  showFile,
  type DbReply,
} from './text';

/** The field list may take this much; the newest document gets the rest. */
const FIELDS_LIMIT = 2400;

const fieldLine = (field: InspectField, t: BoundTranslate): string => {
  const parts = [`\`${field.path}\``, field.type];
  if (field.indexed) parts.push(t('replies:db_inspect.indexed'));
  if (field.enumValues !== undefined) parts.push(field.enumValues.join(' | '));
  if (field.ref !== undefined) parts.push(`→ ${field.ref}`);
  return parts.join(' · ');
};

export const buildSchemaReply = (
  description: CollectionDescription,
  guild: string,
  t: BoundTranslate,
): DbReply => {
  const lines = [
    t('replies:db_inspect.guild', { guild: escapeMarkdown(guild) }),
    t('replies:db_inspect.schema.count', { count: formatCount(description.estimatedCount) }),
    ...(description.registered ? [] : [t('replies:db_inspect.schema.unregistered')]),
    ...(description.inferred ? [t('replies:db_inspect.schema.inferred')] : []),
    t('replies:db_inspect.schema.indexes', {
      indexes: description.indexes.map((index) => index.keys.join('+')).join(', ') || '—',
    }),
    '',
    ...description.fields.map((field) => fieldLine(field, t)),
  ];
  const files: AttachmentBuilder[] = [];
  const fullText = lines.join('\n');
  const shown = joinWithinLimit(lines, {
    maxLength: FIELDS_LIMIT,
    more: (hidden) => `-# ${t('replies:db_inspect.schema.more_fields', { count: hidden })}`,
  });
  // The complete field list goes into a file whenever the container shortens it.
  if (shown !== fullText) {
    files.push(
      new AttachmentBuilder(Buffer.from(fullText, 'utf8'), {
        name: safeFileName('txt', 'schema', description.name),
      }),
    );
  }
  const container = new ContainerBuilder()
    .setAccentColor(EMBED_COLORS.info)
    .addTextDisplayComponents(
      textBlock(`## ${t('replies:db_inspect.schema.title', { collection: description.name })}`),
      textBlock(shown),
    )
    .addSeparatorComponents(divider());
  if (description.sample === undefined) {
    container.addTextDisplayComponents(textBlock(t('replies:db_inspect.schema.no_sample')));
  } else {
    const heading = `### ${t('replies:db_inspect.schema.sample_title')}`;
    const inline = codeBlock('json', toJson(description.sample));
    if (v2TextLength([container]) + heading.length + inline.length <= REPLY_TEXT_LIMIT) {
      container.addTextDisplayComponents(textBlock(heading), textBlock(inline));
    } else {
      files.push(
        new AttachmentBuilder(Buffer.from(toJson(description.sample), 'utf8'), {
          name: safeFileName('json', 'sample', description.name),
        }),
      );
      container.addTextDisplayComponents(
        textBlock(heading),
        textBlock(t('replies:db_inspect.document.attached')),
      );
    }
  }
  for (const file of files) showFile(container, file);
  return dbReply(container, files);
};
