/**
 * Caps on `/reply add` entries, declared in a bot's `auto_reply` config block.
 *
 * The schema lives here, not in the auto-reply plugin, because the plugin
 * validates the whole block and the command reads the same keys: one shape
 * keeps the defaults from drifting apart.
 */
import { z } from 'zod';

/** Entries one member may hold in a guild. Managers and bot admins are exempt. */
const DEFAULT_MAX_REPLIES_PER_MEMBER = 50;
/** Entries a guild may hold in total, for everyone. */
const DEFAULT_MAX_REPLIES_PER_GUILD = 1000;
const CEILING = 100_000;

/** Object shape to spread into a strict `auto_reply` schema. */
export const replyLimitsShape = {
  maxRepliesPerMember: z.number().int().min(1).max(CEILING).default(DEFAULT_MAX_REPLIES_PER_MEMBER),
  maxRepliesPerGuild: z.number().int().min(1).max(CEILING).default(DEFAULT_MAX_REPLIES_PER_GUILD),
};

export interface ReplyLimits {
  readonly maxRepliesPerMember: number;
  readonly maxRepliesPerGuild: number;
}

const BotConfigSchema = z
  .object({
    auto_reply: z.object(replyLimitsShape).passthrough().optional(),
  })
  .passthrough();

/**
 * Read the caps from a bot's raw config. An absent block yields the defaults;
 * a malformed value throws so the failure surfaces instead of lifting a cap.
 */
export const parseReplyLimits = (botConfig: unknown): ReplyLimits => {
  const block = BotConfigSchema.parse(botConfig ?? {}).auto_reply;
  return {
    maxRepliesPerMember: block?.maxRepliesPerMember ?? DEFAULT_MAX_REPLIES_PER_MEMBER,
    maxRepliesPerGuild: block?.maxRepliesPerGuild ?? DEFAULT_MAX_REPLIES_PER_GUILD,
  };
};
