/**
 * The weekly digest's two table images, drawn for Discord's dark theme at
 * twice their layout size so they stay sharp when scaled:
 *
 * - Health: one row per bot with a status dot and pre-formatted cells, each
 *   coloured by its tone.
 * - Usage: one row per guild (name over its bot), member counts, a reach
 *   bar, retention, interactions with their coloured change, and seven daily
 *   columns on one vertical axis shared by every row, with the row's peak.
 *
 * Rows arrive translated and formatted (see `tables.ts`); this module only
 * lays them out. Each image's content is also the gallery item's alt text.
 */
import { createCanvas, type CanvasRenderingContext2D } from 'canvas';

import { canvasFont, ensureCanvasFont } from '../../infra/graphics/canvas-font';

export type CellTone = 'normal' | 'muted' | 'ok' | 'warning' | 'failed';

export interface TableCell {
  readonly text: string;
  readonly tone: CellTone;
}

export interface HealthTableRow {
  readonly bot: string;
  /** Colour of the dot before the bot name. */
  readonly status: CellTone;
  /** One cell per column after the bot column. */
  readonly cells: readonly TableCell[];
}

export interface UsageTableRow {
  readonly guild: string;
  /** Drawn under the guild name; absent on a folded row. */
  readonly bot: string | undefined;
  readonly active: string;
  readonly users: string;
  /** `0..1` for the bar; `undefined` draws `reachText` alone. */
  readonly reach: number | undefined;
  readonly reachText: string;
  readonly retention: string;
  readonly uses: string;
  readonly change: string;
  readonly direction: 'up' | 'down' | 'flat';
  /** Interactions per day, oldest first. */
  readonly daily: readonly number[];
  /** The row's peak label, such as `最高 30`. */
  readonly peak: string;
}

export interface TableLabels {
  /** Header of every column, in order. */
  readonly columns: readonly string[];
}

export interface UsageTableLabels extends TableLabels {
  readonly caption: string;
}

const THEME = {
  background: '#2b2d31',
  rule: '#3f4147',
  text: '#dbdee1',
  muted: '#949ba4',
  bar: '#5865f2',
  track: '#404249',
  ok: '#23a55a',
  warning: '#f0b232',
  failed: '#f23f43',
} as const;

const TONE: Readonly<Record<CellTone, string>> = {
  normal: THEME.text,
  muted: THEME.muted,
  ok: THEME.ok,
  warning: THEME.warning,
  failed: THEME.failed,
};

/** Pixels per layout unit; Discord downscales, so text stays crisp. */
const SCALE = 2;
const WIDTH = 1040;
const PAD = 20;
const HEADER = 40;
const CAPTION_LINE = 20;

const HEALTH_ROW = 40;
const HEALTH_COLUMNS = [PAD, 200, 320, 470, 560, 650] as const;

const USAGE_ROW = 54;
const USAGE_COLUMNS = [PAD, 280, 370, 450, 600, 680, 830] as const;
const REACH_BAR = 64;
const DAY_BAR = 14;
const DAY_GAP = 5;
/** Tallest daily column, in layout units. */
export const DAILY_BAR_MAX = 30;

const clip = (ctx: CanvasRenderingContext2D, text: string, width: number): string => {
  if (ctx.measureText(text).width <= width) return text;
  let end = text.length;
  while (end > 0 && ctx.measureText(`${text.slice(0, end)}…`).width > width) end -= 1;
  return `${text.slice(0, end)}…`;
};

/** Split `text` into lines no wider than `width`, breaking anywhere (CJK has no spaces). */
const wrap = (ctx: CanvasRenderingContext2D, text: string, width: number): string[] => {
  const lines: string[] = [];
  let line = '';
  for (const char of text) {
    if (line.length > 0 && ctx.measureText(line + char).width > width) {
      lines.push(line);
      line = char.trim().length === 0 ? '' : char;
    } else {
      line += char;
    }
  }
  if (line.length > 0) lines.push(line);
  return lines;
};

/**
 * Column heights for every row's daily values on one axis: the largest day
 * across all rows is {@link DAILY_BAR_MAX} tall, and a day with any use is at
 * least one unit tall so it never reads as zero.
 */
export const dailyBarHeights = (
  rows: readonly { readonly daily: readonly number[] }[],
): number[][] => {
  const max = Math.max(0, ...rows.flatMap((row) => row.daily));
  return rows.map((row) =>
    row.daily.map((value) =>
      value <= 0 || max === 0 ? 0 : Math.max(1, Math.round((value / max) * DAILY_BAR_MAX)),
    ),
  );
};

const startCanvas = (height: number): { ctx: CanvasRenderingContext2D; toPng: () => Buffer } => {
  const canvas = createCanvas(WIDTH * SCALE, height * SCALE);
  const ctx = canvas.getContext('2d');
  ctx.scale(SCALE, SCALE);
  ctx.fillStyle = THEME.background;
  ctx.fillRect(0, 0, WIDTH, height);
  ctx.textBaseline = 'middle';
  return { ctx, toPng: () => canvas.toBuffer('image/png') };
};

const drawHeader = (
  ctx: CanvasRenderingContext2D,
  labels: readonly string[],
  columns: readonly number[],
): void => {
  ctx.font = canvasFont(14, true);
  ctx.fillStyle = THEME.muted;
  labels.forEach((label, index) => {
    const x = columns[index] ?? PAD;
    const next = columns[index + 1] ?? WIDTH - PAD;
    ctx.fillText(clip(ctx, label, next - x - 8), x, PAD + HEADER / 2);
  });
};

const drawRule = (ctx: CanvasRenderingContext2D, y: number): void => {
  ctx.fillStyle = THEME.rule;
  ctx.fillRect(PAD, y, WIDTH - PAD * 2, 1);
};

/**
 * Draw the health table.
 *
 * @throws {ConfigurationError} when the Canvas font is unavailable.
 */
export const drawHealthTable = (rows: readonly HealthTableRow[], labels: TableLabels): Buffer => {
  ensureCanvasFont();
  const height = PAD + HEADER + rows.length * HEALTH_ROW + PAD;
  const { ctx, toPng } = startCanvas(height);
  drawHeader(ctx, labels.columns, HEALTH_COLUMNS);
  rows.forEach((row, index) => {
    const top = PAD + HEADER + index * HEALTH_ROW;
    const middle = top + HEALTH_ROW / 2;
    drawRule(ctx, top);
    ctx.fillStyle = TONE[row.status];
    ctx.beginPath();
    ctx.arc(PAD + 6, middle, 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.font = canvasFont(16, true);
    ctx.fillStyle = THEME.text;
    ctx.fillText(clip(ctx, row.bot, HEALTH_COLUMNS[1] - PAD - 28), PAD + 20, middle);
    ctx.font = canvasFont(15);
    row.cells.forEach((cell, cellIndex) => {
      const x = HEALTH_COLUMNS[cellIndex + 1] ?? WIDTH - PAD;
      const next = HEALTH_COLUMNS[cellIndex + 2] ?? WIDTH - PAD;
      ctx.fillStyle = TONE[cell.tone];
      ctx.fillText(clip(ctx, cell.text, next - x - 8), x, middle);
    });
  });
  return toPng();
};

/**
 * Draw the usage table with its caption.
 *
 * @throws {ConfigurationError} when the Canvas font is unavailable.
 */
export const drawUsageTable = (
  rows: readonly UsageTableRow[],
  labels: UsageTableLabels,
): Buffer => {
  ensureCanvasFont();
  const measure = createCanvas(WIDTH, 10).getContext('2d');
  measure.font = canvasFont(13);
  const caption = wrap(measure, labels.caption, WIDTH - PAD * 2);
  const body = PAD + HEADER + rows.length * USAGE_ROW;
  const height = body + PAD / 2 + caption.length * CAPTION_LINE + PAD;
  const { ctx, toPng } = startCanvas(height);
  drawHeader(ctx, labels.columns, USAGE_COLUMNS);
  const bars = dailyBarHeights(rows);
  const [guildX, activeX, usersX, reachX, retentionX, usesX, dailyX] = USAGE_COLUMNS;
  rows.forEach((row, index) => {
    const top = PAD + HEADER + index * USAGE_ROW;
    const middle = top + USAGE_ROW / 2;
    drawRule(ctx, top);

    const nameWidth = activeX - guildX - 16;
    ctx.font = canvasFont(16, true);
    ctx.fillStyle = THEME.text;
    if (row.bot === undefined) {
      ctx.fillText(clip(ctx, row.guild, nameWidth), guildX, middle);
    } else {
      ctx.fillText(clip(ctx, row.guild, nameWidth), guildX, middle - 9);
      ctx.font = canvasFont(12);
      ctx.fillStyle = THEME.muted;
      ctx.fillText(clip(ctx, row.bot, nameWidth), guildX, middle + 11);
    }

    ctx.font = canvasFont(15);
    ctx.fillStyle = THEME.text;
    ctx.fillText(row.active, activeX, middle);
    ctx.fillText(row.users, usersX, middle);
    if (row.reach === undefined) {
      ctx.fillText(row.reachText, reachX, middle);
    } else {
      ctx.fillStyle = THEME.track;
      ctx.fillRect(reachX, middle - 5, REACH_BAR, 10);
      ctx.fillStyle = THEME.bar;
      ctx.fillRect(reachX, middle - 5, Math.round(REACH_BAR * Math.min(1, row.reach)), 10);
      ctx.fillStyle = THEME.text;
      ctx.fillText(row.reachText, reachX + REACH_BAR + 8, middle);
    }
    ctx.fillText(row.retention, retentionX, middle);

    ctx.font = canvasFont(15, true);
    ctx.fillText(row.uses, usesX, middle);
    const usesWidth = ctx.measureText(row.uses).width;
    ctx.font = canvasFont(13);
    ctx.fillStyle =
      row.direction === 'up' ? THEME.ok : row.direction === 'down' ? THEME.failed : THEME.muted;
    ctx.fillText(row.change, usesX + usesWidth + 6, middle);

    const baseline = top + USAGE_ROW / 2 + DAILY_BAR_MAX / 2;
    (bars[index] ?? []).forEach((barHeight, day) => {
      const x = dailyX + day * (DAY_BAR + DAY_GAP);
      ctx.fillStyle = THEME.track;
      ctx.fillRect(x, baseline - 1, DAY_BAR, 1);
      if (barHeight > 0) {
        ctx.fillStyle = THEME.bar;
        ctx.fillRect(x, baseline - barHeight, DAY_BAR, barHeight);
      }
    });
    ctx.font = canvasFont(12);
    ctx.fillStyle = THEME.muted;
    const peakX = dailyX + row.daily.length * (DAY_BAR + DAY_GAP) + 6;
    ctx.fillText(clip(ctx, row.peak, WIDTH - PAD - peakX), peakX, middle);
  });

  ctx.font = canvasFont(13);
  ctx.fillStyle = THEME.muted;
  const captionTop = body + PAD / 2;
  caption.forEach((line, index) => {
    ctx.fillText(line, PAD, captionTop + index * CAPTION_LINE + CAPTION_LINE / 2);
  });
  return toPng();
};
