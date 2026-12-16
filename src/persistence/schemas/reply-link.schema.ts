import { Schema, type InferSchemaType } from 'mongoose';

/**
 * Which messages a bot posted in answer to a member's message, so they can be
 * removed when that message is deleted, including after a restart. Stores IDs
 * only. Entries expire through the TTL index; reads also filter on
 * `expires_at`, because MongoDB's TTL sweep runs asynchronously.
 */
export const replyLinkSchema = new Schema({
  bot_id: { type: String, required: true },
  channel_id: { type: String, required: true },
  message_id: { type: String, required: true },
  reply_ids: { type: [String], required: true },
  expires_at: { type: Date, required: true },
});

replyLinkSchema.index({ bot_id: 1, message_id: 1 }, { unique: true });
replyLinkSchema.index({ expires_at: 1 }, { expireAfterSeconds: 0 });

export type ReplyLinkDoc = InferSchemaType<typeof replyLinkSchema>;
