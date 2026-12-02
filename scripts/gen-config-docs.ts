/**
 * Generate `docs/reference/config.md` from the bot configuration schema
 * registry (`src/bot/config-schema.ts`) with zod's JSON Schema export.
 *
 * CLI: `npm run config:docs` writes the file; `npm run config:docs:check`
 * (`--check`) exits 1 when the committed file differs from the schemas.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';

import { format, resolveConfig } from 'prettier';
import { z } from 'zod';

import { BASE_CONFIG_SCHEMA, BOT_NAMES, CONFIG_BLOCKS } from '../src/bot/config-schema';

const ROOT = path.resolve(__dirname, '..');
const OUTPUT = 'docs/reference/config.md';

type JsonSchema = {
  readonly type?: string | readonly string[];
  readonly properties?: Readonly<Record<string, JsonSchema>>;
  readonly required?: readonly string[];
  readonly additionalProperties?: JsonSchema | boolean;
  readonly propertyNames?: JsonSchema;
  readonly items?: JsonSchema;
  readonly anyOf?: readonly JsonSchema[];
  readonly oneOf?: readonly JsonSchema[];
  readonly enum?: readonly unknown[];
  readonly const?: unknown;
  readonly default?: unknown;
  readonly description?: string;
  readonly minimum?: number;
  readonly maximum?: number;
  readonly exclusiveMinimum?: number;
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly minItems?: number;
  readonly maxItems?: number;
  readonly pattern?: string;
};

interface Row {
  readonly field: string;
  readonly type: string;
  readonly required: boolean;
  readonly defaultValue: unknown;
  readonly description: string | undefined;
}

const toJson = (schema: z.ZodType): JsonSchema =>
  z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }) as JsonSchema;

/** The non-null alternatives of a union, so `X | null` reads as `X`, nullable. */
const variants = (schema: JsonSchema): readonly JsonSchema[] =>
  (schema.anyOf ?? schema.oneOf ?? [schema]).filter((v) => v.type !== 'null');

/** zod's `.int()` adds the safe-integer range, which says nothing to a reader. */
const meaningful = (bound: number | undefined): number | undefined =>
  bound === undefined || Math.abs(bound) === Number.MAX_SAFE_INTEGER ? undefined : bound;

const bounds = (schema: JsonSchema): string => {
  const low = meaningful(
    schema.minimum ?? schema.exclusiveMinimum ?? schema.minLength ?? schema.minItems,
  );
  const high = meaningful(schema.maximum ?? schema.maxLength ?? schema.maxItems);
  if (low === undefined && high === undefined) return '';
  if (low !== undefined && high !== undefined) return ` ${low}–${high}`;
  return low !== undefined ? ` ≥ ${low}` : ` ≤ ${high}`;
};

const typeOf = (schema: JsonSchema): string => {
  if (schema.enum !== undefined) return schema.enum.map((v) => JSON.stringify(v)).join(', ');
  if (schema.const !== undefined) return JSON.stringify(schema.const);
  if (schema.anyOf !== undefined || schema.oneOf !== undefined) {
    const nullable = (schema.anyOf ?? schema.oneOf ?? []).some((v) => v.type === 'null');
    const text = [...new Set(variants(schema).map(typeOf))].join(' or ');
    return nullable ? `${text} or null` : text;
  }
  switch (schema.type) {
    case 'array':
      return `array of ${typeOf(schema.items ?? {})}${bounds(schema)}`;
    case 'integer':
    case 'number':
      return `${schema.type}${bounds(schema)}`;
    case 'string':
      return schema.pattern !== undefined ? `string matching \`${schema.pattern}\`` : 'string';
    case 'object':
      if (schema.properties !== undefined) return 'object';
      if (typeof schema.additionalProperties === 'object') {
        return `map of ${typeOf(schema.additionalProperties)}`;
      }
      return 'object';
    case undefined:
      return 'any';
    default:
      return Array.isArray(schema.type) ? schema.type.join(' or ') : String(schema.type);
  }
};

/** Flatten an object schema into one row per field, nested fields as dotted paths. */
const rowsOf = (schema: JsonSchema, prefix: string): Row[] => {
  const rows: Row[] = [];
  for (const object of variants(schema)) {
    const required = new Set(object.required ?? []);
    for (const [key, field] of Object.entries(object.properties ?? {})) {
      const name = prefix === '' ? key : `${prefix}.${key}`;
      rows.push({
        field: name,
        type: typeOf(field),
        required: required.has(key),
        defaultValue: field.default,
        description: field.description,
      });
      rows.push(...nestedRows(field, name));
    }
    if (object.properties === undefined && typeof object.additionalProperties === 'object') {
      rows.push(...nestedRows(object, prefix));
    }
  }
  return rows;
};

const nestedRows = (field: JsonSchema, name: string): Row[] =>
  variants(field).flatMap((variant) => {
    if (variant.properties !== undefined) return rowsOf(variant, name);
    if (variant.type === 'array' && variant.items !== undefined) {
      return variants(variant.items).some((item) => item.properties !== undefined)
        ? rowsOf(variant.items, `${name}[]`)
        : [];
    }
    if (typeof variant.additionalProperties === 'object') {
      return rowsOf(variant.additionalProperties, `${name}.<key>`);
    }
    return [];
  });

/**
 * Merge the rows of union variants (such as an `enabled: false | true`
 * discriminated union) so each field appears once, with every type it allows.
 */
const mergeRows = (rows: readonly Row[]): Row[] => {
  const merged = new Map<string, Row>();
  for (const row of rows) {
    const seen = merged.get(row.field);
    if (seen === undefined) {
      merged.set(row.field, row);
      continue;
    }
    const types = new Set([...seen.type.split(' or '), ...row.type.split(' or ')]);
    merged.set(row.field, {
      field: row.field,
      type: [...types].join(' or '),
      required: seen.required && row.required,
      defaultValue: seen.defaultValue ?? row.defaultValue,
      description: seen.description ?? row.description,
    });
  }
  return [...merged.values()];
};

const cell = (text: string): string => text.replace(/\|/g, '\\|').replace(/\n/g, ' ');

const table = (rows: readonly Row[]): string[] =>
  rows.length === 0
    ? []
    : [
        '| Field | Type | Required | Default | Description |',
        '| --- | --- | --- | --- | --- |',
        ...mergeRows(rows).map(
          (row) =>
            `| \`${cell(row.field)}\` | ${cell(row.type)} | ${row.required ? 'yes' : ''} | ${
              row.defaultValue === undefined ? '' : `\`${cell(JSON.stringify(row.defaultValue))}\``
            } | ${cell(row.description ?? '')} |`,
        ),
        '',
      ];

export const renderConfigReference = (): string => {
  const blocks = Object.entries(CONFIG_BLOCKS);
  const lines = [
    '# Bot configuration reference',
    '',
    '<!-- Generated by `npm run config:docs` from src/bot/config-schema.ts; do not edit. -->',
    '',
    'Every field each bot accepts in its `config.json`, generated from the zod schemas that validate the file at startup. An unknown key, a block on a bot that does not accept it, or an invalid value stops the bot. Operator guidance: [configuration](../configuration.md).',
    '',
    '## Keys by bot',
    '',
    `| Key | ${BOT_NAMES.join(' | ')} |`,
    `| --- | ${BOT_NAMES.map(() => '---').join(' | ')} |`,
    ...Object.keys(BASE_CONFIG_SCHEMA.shape).map(
      (key) => `| \`${key}\` | ${BOT_NAMES.map(() => 'yes').join(' | ')} |`,
    ),
    ...blocks.map(
      ([key, block]) =>
        `| \`${key}\` | ${BOT_NAMES.map((bot) =>
          (block.bots as readonly string[]).includes(bot)
            ? 'required' in block && block.required
              ? 'required'
              : 'yes'
            : '',
        ).join(' | ')} |`,
    ),
    '',
    '## Base fields',
    '',
    'Accepted by every bot.',
    '',
    ...table(rowsOf(toJson(BASE_CONFIG_SCHEMA), '')),
  ];
  for (const [key, block] of blocks) {
    const json = toJson(block.schema);
    const nested = rowsOf(json, key);
    lines.push(
      `## \`${key}\``,
      '',
      `${block.description}. Owner: \`${block.owner}\`.`,
      '',
      ...(nested.length > 0
        ? table(nested)
        : table([
            {
              field: key,
              type: typeOf(json),
              required: 'required' in block && block.required === true,
              defaultValue: json.default,
              description: json.description,
            },
          ])),
    );
  }
  return `${lines.join('\n').trimEnd()}\n`;
};

const main = async (): Promise<void> => {
  const file = path.join(ROOT, OUTPUT);
  const options = (await resolveConfig(file)) ?? {};
  const rendered = await format(renderConfigReference(), {
    ...options,
    filepath: file,
    parser: 'markdown',
  });
  if (process.argv.includes('--check')) {
    let current = '';
    try {
      current = readFileSync(file, 'utf8');
    } catch {
      // A missing file is stale.
    }
    if (current !== rendered) {
      process.stderr.write(`${OUTPUT} is out of date; run npm run config:docs\n`);
      process.exitCode = 1;
      return;
    }
    process.stdout.write(`config:docs ok: ${OUTPUT}\n`);
    return;
  }
  writeFileSync(file, rendered);
  process.stdout.write(`wrote ${OUTPUT}\n`);
};

if (require.main === module) {
  main().catch((error: unknown) => {
    process.stderr.write(`config:docs failed: ${String(error)}\n`);
    process.exitCode = 1;
  });
}
