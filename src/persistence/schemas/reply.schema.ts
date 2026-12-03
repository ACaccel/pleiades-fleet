/**
 * Auto-reply entry, owned per guild. A `keyword` entry answers a member
 * message that equals `input` exactly; a `random` entry has no input and
 * belongs to the pool the auto-reply plugin samples at its configured
 * probability.
 */
import { Schema, type InferSchemaType, type Types } from 'mongoose';

export const REPLY_TYPES = ['keyword', 'random'] as const;
export type ReplyType = (typeof REPLY_TYPES)[number];

export const replySchema = new Schema({
  /** Absent on entries stored before types existed; those read as `keyword`. */
  type: { type: String, enum: REPLY_TYPES, default: 'keyword' },
  /** The exact message a keyword entry answers; random entries have none. */
  input: {
    type: String,
    required(this: { type?: string }): boolean {
      return this.type !== 'random';
    },
  },
  reply: { type: String, required: true },
  /** Member who added the entry; absent on entries added before it was recorded. */
  created_by: { type: String, required: false },
});

// The auto-reply plugin looks up every guild message by exact `input`, so
// without this each message scans the collection. Not unique: several
// replies may share one input. The connection builds it when it opens.
replySchema.index({ input: 1 });
// Random interjections sample `type: 'random'` entries.
replySchema.index({ type: 1 });

export type ReplyDoc = InferSchemaType<typeof replySchema> & {
  readonly _id: Types.ObjectId;
};

/** An entry's type; entries stored before types existed are keyword entries. */
export const replyTypeOf = (doc: Pick<ReplyDoc, 'type'>): ReplyType =>
  doc.type === 'random' ? 'random' : 'keyword';
