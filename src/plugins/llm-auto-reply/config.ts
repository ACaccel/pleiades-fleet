/**
 * Configuration schema and defaults for the LLM auto-reply plugin.
 *
 * Defaults live here in code (zod `.default()`), so a bot may declare an
 * empty / partial `llm_auto_reply` block in its `config.json` and still
 * boot with a fully-formed, safe (disabled) configuration. Enabling it
 * requires an `endpoint`: there is no usable default host. `.strict()`
 * surfaces a mistyped key at startup rather than silently ignoring it.
 */
import { z } from 'zod';

/** Discord's `messages.fetch` ceiling — also the sane upper bound for N. */
const MAX_MESSAGE_COUNT = 100;
/** Upper bound for `maxConcurrent`; far above any sane single-GPU endpoint. */
const MAX_CONCURRENT_CEILING = 64;
/** Hard cap so a typo cannot hold a request open for minutes. */
const MAX_TIMEOUT_MS = 60_000;

const ConfigSchema = z
  .object({
    /** Master switch. Off by default so the feature is strictly opt-in. */
    enabled: z.boolean().default(false),
    /** Per-message chance (0..1) of attempting a reply. */
    probability: z.number().min(0).max(1).default(0.05),
    /** How many recent messages (N) to fetch and require for context. */
    messageCount: z.number().int().positive().max(MAX_MESSAGE_COUNT).default(5),
    /** The burst window (M), in seconds: the N messages must span <= this. */
    windowSeconds: z.number().positive().default(30),
    /**
     * Minimum seconds between two consecutive replies in the same channel.
     * `0` disables the cooldown. An @-mention reply skips this check but
     * still records its timestamp, so a following automatic reply observes
     * the gap.
     */
    cooldownSeconds: z.number().min(0).default(30),
    /**
     * Minimum seconds between two @-mention replies requested by the same
     * user. An @-mention skips the channel cooldown, so without this a single
     * member could keep the LLM endpoint busy. `0` disables the limit.
     */
    forcedCooldownSeconds: z.number().min(0).default(10),
    /**
     * Cap on reply attempts (automatic and @-mention) running at once across
     * the whole plugin. A message that arrives while the cap is reached is
     * dropped silently, which bounds the load on the self-hosted endpoint.
     */
    maxConcurrent: z.number().int().positive().max(MAX_CONCURRENT_CEILING).default(2),
    /**
     * Self-hosted LLM chat endpoint URL. Required while `enabled` is true;
     * a disabled block may omit it, since the plugin then never dials out.
     */
    endpoint: z
      .url()
      .optional()
      .describe('Self-hosted chat endpoint URL; required when `enabled` is true'),
    /** Per-request HTTP timeout in milliseconds. */
    timeoutMs: z.number().int().positive().max(MAX_TIMEOUT_MS).default(10_000),
  })
  .strict()
  .superRefine((config, ctx) => {
    if (config.enabled && config.endpoint === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['endpoint'],
        message: 'endpoint is required when llm_auto_reply is enabled',
      });
    }
  });

export type LlmAutoReplyPluginConfig = z.infer<typeof ConfigSchema>;

/** An absent block yields the disabled defaults. */
export const parseLlmAutoReplyConfig = (raw: unknown): LlmAutoReplyPluginConfig =>
  ConfigSchema.parse(raw ?? {});

/** The block schema, for the bot config registry (`src/bot/config-schema.ts`). */
export { ConfigSchema as llmAutoReplyConfigSchema };
