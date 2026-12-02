/**
 * Bounds shared by every LLM provider client.
 *
 * A chat request holds the member's concurrency slot until it settles;
 * the SDK defaults (Anthropic and OpenAI: 10 minutes with two retries;
 * Gemini: no timeout with four retries) would let one stalled request
 * hold it for half an hour.
 */

/** Ceiling for a single provider attempt, in milliseconds. */
export const LLM_REQUEST_TIMEOUT_MS = 60_000;

/** Retries after the first attempt, for transient failures only. */
export const LLM_MAX_RETRIES = 1;
