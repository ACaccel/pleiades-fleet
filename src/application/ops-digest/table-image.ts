/**
 * The weekly digest's guild table as a PNG: one row per guild with its bot,
 * a reach bar, retention, uses with their change and a seven-day sparkline,
 * and a caption defining the measures. Labels arrive translated; every
 * number is also in the card's text fallback.
 */
import { createCanvas, type CanvasRenderingContext2D } from 'canvas';

import { canvasFont, ensureCanvasFont } from '../../infra/graphics/canvas-font';

export interface GuildTableRow {
  readonly guild: string;
  readonly bot: string;
  /** `0..1`; `undefined` draws an empty cell. */
  readonly reach: number | undefined;
  readonly retention: number | undefined;
  readonly uses: number;
  /** Rendered change, such as `▲12%`. */
  readonly change: string;
  readonly direction: 'up' | 'down' | 'flat';
  readonly daily: readonly number[];
}

export interface GuildTableLabels {
  readonly guild: string;
  readonly bot: string;
  readonly reach: string;
  readonly retention: string;
  readonly uses: string;
  readonly trend: string;
  readonly caption: string;
  /** Shown for an absent value. */
  readonly none: string;
}

const THEME = {
  background: '#2b2d31',
  rule: '#3f4147',
  text: '#dbdee1',
  muted: '#949ba4',
  bar: '#5865f2',
  track: '#404249',
  up: '#23a55a',
  down: '#f23f43',
} as const;

const WIDTH = 1000;
const PAD = 24;
const HEADER = 44;
const ROW = 40;
const CAPTION_LINE = 22;
const COLUMNS = { guild: PAD, bot: 300, reach: 420, retention: 590, uses: 690, trend: 850 };
const BAR_WIDTH = 100;
const SPARK_WIDTH = 120;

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

const percent = (value: number): string => `${Math.round(value * 100)}%`;

const sparkline = (
  ctx: CanvasRenderingContext2D,
  values: readonly number[],
  x: number,
  y: number,
): void => {
  const max = Math.max(1, ...values);
  const step = values.length > 1 ? SPARK_WIDTH / (values.length - 1) : 0;
  const height = ROW - 16;
  ctx.strokeStyle = THEME.bar;
  ctx.lineWidth = 2;
  ctx.beginPath();
  values.forEach((value, index) => {
    const px = x + index * step;
    const py = y + height - (value / max) * height;
    if (index === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  });
  ctx.stroke();
};

/**
 * Draw the table.
 *
 * @throws {ConfigurationError} when the Canvas font is unavailable.
 */
export const drawGuildTable = (
  rows: readonly GuildTableRow[],
  labels: GuildTableLabels,
): Buffer => {
  ensureCanvasFont();
  const measure = createCanvas(WIDTH, 10).getContext('2d');
  measure.font = canvasFont(15);
  const caption = wrap(measure, labels.caption, WIDTH - PAD * 2);
  const height = PAD + HEADER + rows.length * ROW + PAD / 2 + caption.length * CAPTION_LINE + PAD;
  const canvas = createCanvas(WIDTH, height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = THEME.background;
  ctx.fillRect(0, 0, WIDTH, height);
  ctx.textBaseline = 'middle';

  ctx.font = canvasFont(16, true);
  ctx.fillStyle = THEME.muted;
  const headerY = PAD + HEADER / 2;
  ctx.fillText(labels.guild, COLUMNS.guild, headerY);
  ctx.fillText(labels.bot, COLUMNS.bot, headerY);
  ctx.fillText(labels.reach, COLUMNS.reach, headerY);
  ctx.fillText(labels.retention, COLUMNS.retention, headerY);
  ctx.fillText(labels.uses, COLUMNS.uses, headerY);
  ctx.fillText(labels.trend, COLUMNS.trend, headerY);

  rows.forEach((row, index) => {
    const top = PAD + HEADER + index * ROW;
    const middle = top + ROW / 2;
    ctx.fillStyle = THEME.rule;
    ctx.fillRect(PAD, top, WIDTH - PAD * 2, 1);
    ctx.font = canvasFont(17, true);
    ctx.fillStyle = THEME.text;
    ctx.fillText(clip(ctx, row.guild, COLUMNS.bot - COLUMNS.guild - 16), COLUMNS.guild, middle);
    ctx.font = canvasFont(16);
    ctx.fillStyle = THEME.muted;
    ctx.fillText(clip(ctx, row.bot, COLUMNS.reach - COLUMNS.bot - 12), COLUMNS.bot, middle);
    ctx.fillStyle = THEME.text;
    if (row.reach === undefined) {
      ctx.fillText(labels.none, COLUMNS.reach, middle);
    } else {
      ctx.fillStyle = THEME.track;
      ctx.fillRect(COLUMNS.reach, middle - 6, BAR_WIDTH, 12);
      ctx.fillStyle = THEME.bar;
      ctx.fillRect(COLUMNS.reach, middle - 6, Math.round(BAR_WIDTH * row.reach), 12);
      ctx.fillStyle = THEME.text;
      ctx.fillText(percent(row.reach), COLUMNS.reach + BAR_WIDTH + 10, middle);
    }
    ctx.fillText(
      row.retention === undefined ? labels.none : percent(row.retention),
      COLUMNS.retention,
      middle,
    );
    const uses = String(row.uses);
    ctx.fillText(uses, COLUMNS.uses, middle);
    ctx.fillStyle =
      row.direction === 'up' ? THEME.up : row.direction === 'down' ? THEME.down : THEME.muted;
    ctx.fillText(row.change, COLUMNS.uses + ctx.measureText(uses).width + 8, middle);
    sparkline(ctx, row.daily, COLUMNS.trend, top + 8);
  });

  ctx.font = canvasFont(15);
  ctx.fillStyle = THEME.muted;
  const captionTop = PAD + HEADER + rows.length * ROW + PAD / 2;
  caption.forEach((line, index) => {
    ctx.fillText(line, PAD, captionTop + index * CAPTION_LINE + CAPTION_LINE / 2);
  });
  return canvas.toBuffer('image/png');
};
