/**
 * Auto-reply pair: when a user message matches `input` exactly, the bot
 * posts `reply`. Owned per guild.
 */
import { Schema, type InferSchemaType, type Types } from 'mongoose';

export const replySchema = new Schema({
  input: { type: String, required: true },
  reply: { type: String, required: true },
  /** Member who added the pair; absent on pairs added before it was recorded. */
  created_by: { type: String, required: false },
});

// The auto-reply plugin looks up every guild message by exact `input`, so
// without this each message scans the collection. Not unique: several
// replies may share one input. The connection builds it when it opens.
replySchema.index({ input: 1 });

export type ReplyDoc = InferSchemaType<typeof replySchema> & {
  readonly _id: Types.ObjectId;
};
