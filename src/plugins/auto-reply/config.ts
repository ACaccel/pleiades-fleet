/** Configuration schema and defaults for the auto-reply plugin and `/reply add` caps. */
import { z } from 'zod';

import { replyLimitsShape } from '../../core/config/reply-limits';

const ConfigSchema = z
  .object({
    /** Chance that any eligible message draws an entry from the guild's random pool. */
    globalLuckyProbability: z
      .number()
      .min(0, 'globalLuckyProbability must be between 0 and 1')
      .max(1, 'globalLuckyProbability must be between 0 and 1')
      .default(0.005),
    /** `/reply add` caps; read by the command, validated here with the block. */
    ...replyLimitsShape,
  })
  .strict();

type AutoReplyPluginConfig = z.infer<typeof ConfigSchema>;

/**
 * An absent block yields the defaults.
 *
 * @throws {z.ZodError} on an invalid block, including a probability outside 0–1.
 */
export const parseAutoReplyConfig = (raw: unknown): AutoReplyPluginConfig =>
  ConfigSchema.parse(raw ?? {});

/** The block schema, for the bot config registry (`src/bot/config-schema.ts`). */
export { ConfigSchema as autoReplyConfigSchema };
