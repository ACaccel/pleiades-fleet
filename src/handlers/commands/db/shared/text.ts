/** Size limits and text helpers for `/db` replies. */
import { FileBuilder, type AttachmentBuilder, type ContainerBuilder } from 'discord.js';

import { v2Edit } from '../../../../infra/discord/v2';

/** Text the parts of one reply may use together; the V2 limit is 4000. */
export const REPLY_TEXT_LIMIT = 3900;
export const SUMMARY_PART_LIMIT = 60;

/** A V2 reply body; `files` are shown through File components in the container. */
export type DbReply = ReturnType<typeof v2Edit> & { files: AttachmentBuilder[] };

export const truncate = (text: string, limit: number): string =>
  text.length <= limit ? text : `${text.slice(0, Math.max(0, limit - 1))}…`;

/** Keep stored text from closing the code block it is shown in. */
export const codeBlock = (language: string, text: string): string =>
  `\`\`\`${language}\n${text.replace(/```/g, '`​``')}\n\`\`\``;

/** An attachment name built from stored values, limited to safe characters. */
export const safeFileName = (extension: string, ...parts: readonly string[]): string =>
  `${parts
    .join('-')
    .replace(/[^A-Za-z0-9_.-]/g, '_')
    .slice(0, 80)}.${extension}`;

export const formatCount = (count: number): string => count.toLocaleString('en-US');

export const formatBytes = (bytes: number): string => {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${unit === 0 ? value : value.toFixed(1)} ${units[unit] ?? 'B'}`;
};

/** Fit lines into one text, dropping the tail; an over-long first line is cut. */
export const joinLines = (lines: readonly string[], limit = REPLY_TEXT_LIMIT): string => {
  let text = '';
  for (const line of lines) {
    const next = text.length === 0 ? line : `${text}\n${line}`;
    if (next.length > limit) return text.length === 0 ? truncate(line, limit) : text;
    text = next;
  }
  return text;
};

/**
 * A reply of one container that mentions nobody. Clearing content and embeds
 * converts a panel sent as an embed before the V2 redesign.
 */
export const dbReply = (
  container: ContainerBuilder,
  files: readonly AttachmentBuilder[] = [],
): DbReply => ({ ...v2Edit([container]), files: [...files] });

/**
 * Adds `file` to the reply's container. A V2 message shows an attachment only
 * through a component that references it.
 */
export const showFile = (container: ContainerBuilder, file: AttachmentBuilder): ContainerBuilder =>
  container.addFileComponents(new FileBuilder().setURL(`attachment://${file.name ?? ''}`));
