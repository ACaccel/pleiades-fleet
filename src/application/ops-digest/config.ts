/**
 * The `ops_digest` block of konata's `config.json`: where and when the
 * operator digest posts. The digest also needs `usage.hubGuildId`, whose
 * database lists the bots and guilds it covers.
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

/** Weekday names, indexed like `Date#getUTCDay`. */
export const WEEKDAYS = [
  'sunday',
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
] as const;

const snowflake = z.string().regex(/^\d{17,20}$/, 'must be a Discord ID');

const ConfigSchema = z
  .object({
    enabled: z.boolean().default(true).describe('Post the digest; `true` when omitted'),
    guildId: snowflake.describe('Guild of the operator channel'),
    channelId: snowflake.describe('Channel the digest posts to'),
    time: z
      .string()
      .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'must be HH:MM')
      .default('09:00')
      .describe('Local posting time, `HH:MM`; `09:00`'),
    timeZone: z
      .string()
      .refine(isTimeZone, 'must be an IANA time zone')
      .optional()
      .describe('IANA zone of `time` and of the digest days; `usage.timeZone` when omitted'),
    weeklyOn: z
      .enum(WEEKDAYS)
      .default('monday')
      .describe('Weekday that also posts the weekly digest; `monday`'),
  })
  .strict();

export type OpsDigestConfig = z.infer<typeof ConfigSchema>;

/**
 * Parse the block; `undefined` when it is absent.
 *
 * @throws {z.ZodError} on an invalid block.
 */
export const parseOpsDigestConfig = (raw: unknown): OpsDigestConfig | undefined =>
  raw === undefined ? undefined : ConfigSchema.parse(raw);

/** The block schema, for the bot config registry (`src/bot/config-schema.ts`). */
export { ConfigSchema as opsDigestConfigSchema };
