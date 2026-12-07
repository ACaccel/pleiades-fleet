/**
 * The `usage` block of a bot's `config.json`: whether the bot records
 * feature usage, the time zone that splits usage days, how long member
 * activity is kept, and the hub guild that holds the bot presence registry.
 */
import { z } from 'zod';

const isTimeZone = (zone: string): boolean => {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
};

const ConfigSchema = z
  .object({
    enabled: z.boolean().default(true).describe('Record usage counters; `true` when omitted'),
    timeZone: z
      .string()
      .refine(isTimeZone, 'must be an IANA time zone')
      .default('Asia/Taipei')
      .describe('IANA zone that splits usage days, independent of `timeZone`; `Asia/Taipei`'),
    memberRetentionDays: z
      .number()
      .int()
      .min(1)
      .max(3650)
      .default(365)
      .describe('Days member activity rows are kept after their day ends; 365'),
    hubGuildId: z
      .string()
      .regex(/^\d{17,20}$/, 'must be a Discord ID')
      .optional()
      .describe('Guild whose database holds the bot presence registry; none when omitted'),
  })
  .strict();

export type UsageConfig = z.infer<typeof ConfigSchema>;

/**
 * An absent block yields the defaults.
 *
 * @throws {z.ZodError} on an invalid block.
 */
export const parseUsageConfig = (raw: unknown): UsageConfig => ConfigSchema.parse(raw ?? {});

/** The block schema, for the bot config registry (`src/bot/config-schema.ts`). */
export { ConfigSchema as usageConfigSchema };
