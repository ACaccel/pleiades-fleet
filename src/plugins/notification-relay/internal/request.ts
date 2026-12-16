/**
 * The request contract of `PUT /notifications/:route/:key`.
 *
 * The contract describes a card, not what the caller is: a title, text, a
 * tone, labelled fields and a list of stages. It names no caller and no kind
 * of event, so a deployment, an alert and a report use the same fields. Every
 * word on the card comes from the caller verbatim, in the caller's language;
 * the relay adds only the time and the late-delivery line.
 */
import { z } from 'zod';

/** Caller-chosen idempotency key naming one notification thread. */
export const THREAD_KEY_PATTERN = /^[A-Za-z0-9._-]{1,100}$/;

const STAGE_STATES = ['pending', 'running', 'done', 'failed', 'skipped'] as const;
const NOTIFICATION_TONES = ['neutral', 'info', 'success', 'warning', 'danger'] as const;

export type StageState = (typeof STAGE_STATES)[number];
export type NotificationTone = (typeof NOTIFICATION_TONES)[number];

/** Fields a card may carry, and the text they may hold together. */
const FIELDS_LIMIT = 8;
export const FIELDS_TEXT_LIMIT = 1500;

const httpUrl = z
  .url()
  .max(500)
  .refine((value) => /^https?:$/.test(new URL(value).protocol), 'must be an http(s) URL');

const FieldSchema = z
  .object({ label: z.string().min(1).max(64), value: z.string().min(1).max(500) })
  .strict();

/** Bounds keep each part within Discord's limits; the renderer fits the description to the message total. */
export const NotificationSchema = z
  .object({
    /** The sending service, shown beside the time; a route may serve several callers. */
    source: z.string().min(1).max(64).optional(),
    title: z.string().min(1).max(256),
    description: z.string().max(3000).optional(),
    url: httpUrl.optional(),
    /** The accent colour of the card and nothing else; `neutral` when absent. */
    tone: z.enum(NOTIFICATION_TONES).optional(),
    /** Labelled lines under the body, in order, such as a status or what to do next. */
    fields: z
      .array(FieldSchema)
      .max(FIELDS_LIMIT)
      .refine(
        (fields) =>
          fields.reduce((total, field) => total + field.label.length + field.value.length, 0) <=
          FIELDS_TEXT_LIMIT,
        `labels and values together hold at most ${FIELDS_TEXT_LIMIT} characters`,
      )
      .optional(),
    /** Steps of a process, each drawn with the mark of its state. */
    stages: z
      .array(z.object({ label: z.string().min(1).max(100), state: z.enum(STAGE_STATES) }).strict())
      .max(10)
      .optional(),
    /**
     * The key of an earlier notification on the same route that this one
     * follows up. A new message is then posted as a reply to it, which links
     * the two and, unlike an edit, notifies the channel. Ignored when that
     * message is gone and on later updates of this notification.
     */
    replyTo: z.string().regex(THREAD_KEY_PATTERN).optional(),
    /**
     * When the caller produced this update (ISO 8601 UTC, `Z` suffix); a retried
     * update keeps its original time. The card shows it instead of the delivery
     * time, and an update delivered long after it is marked as late.
     */
    occurredAt: z.iso.datetime().optional(),
  })
  .strict();

export type Notification = z.infer<typeof NotificationSchema>;

/** Clock skew tolerated between a caller and the relay for `occurredAt`. */
export const OCCURRED_AT_MAX_SKEW_MS = 5 * 60_000;

/**
 * Parse a request body against the relay clock. Persisted copies of a
 * notification use {@link NotificationSchema} alone, because only a fresh
 * request can be checked against the current time.
 */
export const parseNotificationRequest = (
  body: unknown,
  now: Date,
): z.ZodSafeParseResult<Notification> =>
  NotificationSchema.superRefine((notification, ctx) => {
    if (
      notification.occurredAt !== undefined &&
      Date.parse(notification.occurredAt) - now.getTime() > OCCURRED_AT_MAX_SKEW_MS
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['occurredAt'],
        message: 'must not be in the future',
      });
    }
  }).safeParse(body);
