/**
 * A single document in one container: indented JSON, attached when it does not
 * fit. Archived messages show author, channel, time and content; their full
 * JSON is attached.
 */
import { AttachmentBuilder, ContainerBuilder, escapeMarkdown } from 'discord.js';

import { idString, toJson, valueAt } from '../../../../application/db-inspect/display';
import type { DocumentView } from '../../../../application/db-inspect/service';
import type { BoundTranslate } from '../../../../core/i18n';
import { EMBED_COLORS } from '../../../../infra/discord/presentation-colors';
import { divider, textBlock } from '../../../../infra/discord/v2';

import {
  REPLY_TEXT_LIMIT,
  codeBlock,
  dbReply,
  joinLines,
  safeFileName,
  showFile,
  truncate,
  type DbReply,
} from './text';
import { discordTime, timeOf } from './values';

/** The names block may take at most this much of the reply's text. */
const NAMES_LIMIT = 1000;
/** Attachment URLs of a message may take at most this much. */
const URLS_LIMIT = 1000;

const namesBlock = (names: ReadonlyMap<string, string>, t: BoundTranslate): string | undefined =>
  names.size === 0
    ? undefined
    : joinLines(
        [
          `**${t('replies:db_inspect.document.names')}**`,
          ...[...names].map(([id, name]) => `\`${id}\` ${escapeMarkdown(name)}`),
        ],
        NAMES_LIMIT,
      );

const labelled = (label: string, value: string): string => `**${label}** ${value}`;

/** Author, channel, time, deletion and attachment URLs of an archived message. */
const messageDetails = (
  view: DocumentView,
  t: BoundTranslate,
): { readonly lines: string; readonly content: string | undefined; readonly deleted: boolean } => {
  const { document, names } = view;
  const text = (path: string): string | undefined => {
    const value = valueAt(document, path);
    return typeof value === 'string' && value.length > 0 ? value : undefined;
  };
  const authorId = text('author.id');
  const channelId = text('channelId');
  const created = timeOf(valueAt(document, 'createdTimestamp'));
  const deleted = timeOf(valueAt(document, 'deletedAt'));
  const attachments = valueAt(document, 'attachments');
  const urls = (Array.isArray(attachments) ? attachments : [])
    .map((entry) => (entry as { url?: unknown } | null)?.url)
    .filter((url): url is string => typeof url === 'string');
  const author = [text('author.username'), authorId === undefined ? undefined : `(${authorId})`]
    .filter((part) => part !== undefined)
    .join(' ');
  const lines = [
    labelled(
      t('replies:db_inspect.message.author'),
      author.length === 0 ? '—' : escapeMarkdown(author),
    ),
    labelled(
      t('replies:db_inspect.message.channel'),
      channelId === undefined
        ? '—'
        : `<#${channelId}> ${escapeMarkdown(names.get(channelId) ?? '')}`.trim(),
    ),
    labelled(
      t('replies:db_inspect.message.time'),
      created === undefined ? '—' : discordTime(created),
    ),
    ...(deleted === undefined
      ? []
      : [labelled(t('replies:db_inspect.message.deleted'), discordTime(deleted))]),
    ...(urls.length === 0
      ? []
      : [joinLines([`**${t('replies:db_inspect.message.attachments')}**`, ...urls], URLS_LIMIT)]),
  ].join('\n');
  return { lines, content: text('content'), deleted: deleted !== undefined };
};

export const buildDocumentReply = (
  view: DocumentView,
  guild: string,
  t: BoundTranslate,
): DbReply => {
  const json = toJson(view.document);
  const id = idString(view.document);
  const isMessage = view.collection === 'messages';
  const title = `## ${escapeMarkdown(
    truncate(t('replies:db_inspect.document.title', { collection: view.collection, id }), 200),
  )}`;
  const footer = `-# ${escapeMarkdown(truncate(guild, 200))}`;
  const names = namesBlock(view.names, t);
  const message = isMessage ? messageDetails(view, t) : undefined;
  // What the fixed parts leave of the text limit goes to the content or JSON.
  const room =
    REPLY_TEXT_LIMIT -
    [title, footer, names, message?.lines].reduce((sum, part) => sum + (part?.length ?? 0), 0);
  const inline = codeBlock('json', json);
  const attach = isMessage || inline.length > room;
  const file = attach
    ? new AttachmentBuilder(Buffer.from(json, 'utf8'), {
        name: safeFileName('json', view.collection, id),
      })
    : undefined;
  const container = new ContainerBuilder()
    .setAccentColor(message?.deleted === true ? EMBED_COLORS.neutral : EMBED_COLORS.info)
    .addTextDisplayComponents(textBlock(title));
  if (message !== undefined) {
    container.addTextDisplayComponents(
      textBlock(
        truncate(message.content ?? t('replies:db_inspect.message.no_content'), Math.max(1, room)),
      ),
      textBlock(message.lines),
    );
  } else {
    container.addTextDisplayComponents(
      textBlock(attach ? t('replies:db_inspect.document.attached') : inline),
    );
  }
  if (names !== undefined) container.addTextDisplayComponents(textBlock(names));
  if (file !== undefined) showFile(container.addSeparatorComponents(divider()), file);
  container.addTextDisplayComponents(textBlock(footer));
  return dbReply(container, file === undefined ? [] : [file]);
};
