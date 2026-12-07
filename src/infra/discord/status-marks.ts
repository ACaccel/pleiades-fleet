/**
 * Status marks shown before a status line: line icons the bot uploads as its own
 * application emoji, with the coloured Unicode circles as the fallback until (or
 * unless) the upload succeeds.
 *
 * Application emoji belong to one Discord application, so every bot process
 * syncs its own copy at startup. Names carry {@link STATUS_ICON_VERSION}; changing
 * an icon's drawing means bumping it, so the next sync uploads the new icons and
 * deletes the previous version's.
 */
import { createCanvas, type CanvasRenderingContext2D } from 'canvas';
import type { Client } from 'discord.js';

import type { Logger } from '../../core/logger';

export const STATUS_MARKS = ['ok', 'warning', 'failed', 'running', 'off'] as const;
export type StatusMark = (typeof STATUS_MARKS)[number];

const FALLBACK: Readonly<Record<StatusMark, string>> = {
  ok: '🟢',
  warning: '🟡',
  failed: '🔴',
  running: '🔵',
  off: '⚪',
};
const COLORS: Readonly<Record<StatusMark, string>> = {
  ok: '#23a55a',
  warning: '#f0b232',
  failed: '#f23f43',
  running: '#5865f2',
  off: '#80848e',
};

const STATUS_ICON_VERSION = 1;
/** Discord application emoji images are 128 x 128. */
const ICON_SIZE = 128;
/** Icons are drawn on an 18-unit grid, inset so the glyph fills about 80% of the emoji box. */
const GRID = 18;
const INSET = 13;
const STATUS_EMOJI_NAME = /^status_[a-z]+_v\d+$/;

export const statusEmojiName = (mark: StatusMark): string =>
  `status_${mark}_v${STATUS_ICON_VERSION}`;

const registered = new Map<StatusMark, string>();

/** The mark for `state`: the uploaded emoji when synced, otherwise a Unicode circle. */
export const statusMark = (state: StatusMark): string => registered.get(state) ?? FALLBACK[state];

const stroke = (ctx: CanvasRenderingContext2D, width: number, draw: () => void): void => {
  ctx.lineWidth = width;
  ctx.beginPath();
  draw();
  ctx.stroke();
};

/** A 128 x 128 PNG of the line icon for `state`. */
export const drawStatusMark = (state: StatusMark): Buffer => {
  const canvas = createCanvas(ICON_SIZE, ICON_SIZE);
  const ctx = canvas.getContext('2d');
  const scale = (ICON_SIZE - INSET * 2) / GRID;
  ctx.translate(INSET, INSET);
  ctx.scale(scale, scale);
  ctx.strokeStyle = COLORS[state];
  ctx.fillStyle = COLORS[state];
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  switch (state) {
    case 'ok':
      stroke(ctx, 2.2, () => {
        ctx.moveTo(4, 9.5);
        ctx.lineTo(7.2, 12.7);
        ctx.lineTo(14, 5.8);
      });
      break;
    case 'warning':
      stroke(ctx, 2.4, () => {
        ctx.moveTo(9, 4);
        ctx.lineTo(9, 10.2);
      });
      ctx.beginPath();
      ctx.arc(9, 13.6, 1.4, 0, Math.PI * 2);
      ctx.fill();
      break;
    case 'failed':
      stroke(ctx, 2.2, () => {
        ctx.moveTo(5, 5);
        ctx.lineTo(13, 13);
        ctx.moveTo(13, 5);
        ctx.lineTo(5, 13);
      });
      break;
    case 'running':
      stroke(ctx, 2.2, () => ctx.arc(9, 9, 6.2, -Math.PI / 2, Math.PI));
      break;
    case 'off':
      stroke(ctx, 2.2, () => {
        ctx.moveTo(5, 9);
        ctx.lineTo(13, 9);
      });
      break;
    default: {
      const unreachable: never = state;
      throw new TypeError(`Unknown status mark ${String(unreachable)}`);
    }
  }
  return canvas.toBuffer('image/png');
};

interface StoredEmoji {
  readonly id: string;
  readonly name: string | null;
}
/** The application emoji operations a sync needs. */
export interface StatusEmojiStore {
  list(): Promise<readonly StoredEmoji[]>;
  create(name: string, image: Buffer): Promise<StoredEmoji>;
  delete(id: string): Promise<void>;
}

/** The store backed by the logged-in client's application emoji. */
export const applicationEmojiStore = (client: Client<true>): StatusEmojiStore => ({
  list: async () => [...(await client.application.emojis.fetch()).values()],
  create: (name, image) => client.application.emojis.create({ name, attachment: image }),
  delete: (id) => client.application.emojis.delete(id),
});

/**
 * Uploads missing status emoji, deletes those of older icon versions and points
 * {@link statusMark} at the uploaded ones. Each failure only logs: a mark that
 * could not be synced keeps its Unicode fallback.
 */
export const syncStatusMarks = async (store: StatusEmojiStore, logger: Logger): Promise<void> => {
  let existing: readonly StoredEmoji[];
  try {
    existing = await store.list();
  } catch (err) {
    logger.warn({ err }, 'Status emoji not listed; status lines keep Unicode marks');
    return;
  }
  const current = new Set<string>(STATUS_MARKS.map(statusEmojiName));
  for (const emoji of existing) {
    if (emoji.name === null || !STATUS_EMOJI_NAME.test(emoji.name) || current.has(emoji.name))
      continue;
    await store.delete(emoji.id).catch((err: unknown) => {
      logger.warn({ err, emoji: emoji.name }, 'Outdated status emoji not deleted');
    });
  }
  for (const mark of STATUS_MARKS) {
    const name = statusEmojiName(mark);
    try {
      const emoji =
        existing.find((candidate) => candidate.name === name) ??
        (await store.create(name, drawStatusMark(mark)));
      registered.set(mark, `<:${name}:${emoji.id}>`);
    } catch (err) {
      logger.warn({ err, emoji: name }, 'Status emoji not uploaded; its lines keep a Unicode mark');
    }
  }
};

/** Forgets synced emoji so {@link statusMark} returns the Unicode fallbacks. */
export const resetStatusMarks = (): void => {
  registered.clear();
};
