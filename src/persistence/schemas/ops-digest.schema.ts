import { Schema, type InferSchemaType } from 'mongoose';

/** The digests the operator digest posts. */
const OPS_DIGEST_KINDS = ['daily', 'weekly'] as const;
export type OpsDigestKind = (typeof OPS_DIGEST_KINDS)[number];

/**
 * One operator digest run in the usage hub guild's database
 * (`usage.hubGuildId`): which bot posted which digest for which period, so
 * a restart or a catch-up run never posts the same period twice. `period` is
 * the last usage day the digest covers (`YYYY-MM-DD`). A run is `claimed`
 * before it posts and `posted` after; a claim older than a few minutes
 * belongs to a run that died and may be taken over. Read and write through
 * `OpsDigestRunRepo`.
 */
export const opsDigestRunSchema = new Schema(
  {
    bot: { type: String, required: true },
    kind: { type: String, required: true, enum: OPS_DIGEST_KINDS },
    period: { type: String, required: true },
    state: { type: String, required: true, enum: ['claimed', 'posted'] },
    claimed_at: { type: Date, required: true },
    posted_at: { type: Date, required: false },
    message_id: { type: String, required: false },
  },
  { collection: 'ops_digest_runs' },
);

opsDigestRunSchema.index({ bot: 1, kind: 1, period: 1 }, { unique: true });

export type OpsDigestRunDoc = InferSchemaType<typeof opsDigestRunSchema>;
