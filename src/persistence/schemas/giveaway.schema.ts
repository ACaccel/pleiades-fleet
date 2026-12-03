import { Schema, type InferSchemaType, type Types } from 'mongoose';

/**
 * A running giveaway, keyed by its card's message ID and deleted once drawn
 * or cancelled. `participants` holds members who entered with the card's
 * button; giveaways posted before the button collect 🎉 reactions instead,
 * and the draw reads both.
 */
export const giveawaySchema = new Schema({
  winner_num: { type: Number, required: true },
  prize: { type: String, required: true },
  /** Absent on giveaways posted before the card; the draw then reads it from the embed. */
  description: { type: String, required: false },
  end_time: { type: Number, required: true },
  channel_id: { type: String, required: true },
  prize_owner_id: { type: String, required: true },
  participants: [{ type: String, required: true }],
  /** Every read and write looks a giveaway up by its card; indexed so none scans. */
  message_id: { type: String, required: true, index: true },
});

export type GiveawayDoc = InferSchemaType<typeof giveawaySchema> & {
  readonly _id: Types.ObjectId;
};
