import type { LLMUsage } from './types';

/**
 * Per-million-token USD pricing as `[input, output]`.
 *
 * These rates are estimates based on each provider's public list price at
 * commit time and are intended as a rough cost indicator only — actual billing
 * may differ (cached input discounts, batch pricing, web-search surcharges,
 * region pricing, etc. are not modelled). Update this table when pricing
 * changes; missing entries cause `calculateCost` to return null and the
 * caller should display "?" instead of a misleading number.
 */
const MODEL_PRICING_USD_PER_M: Record<string, [number, number]> = {
  // OpenAI (https://openai.com/api/pricing)
  'gpt-4o': [2.5, 10],
  'gpt-4o-mini': [0.15, 0.6],
  'gpt-4-turbo': [10, 30],
  'gpt-4': [30, 60],
  'gpt-3.5-turbo': [0.5, 1.5],
  o1: [15, 60],
  'o3-mini': [1.1, 4.4],
  o3: [10, 40],
  'gpt-5': [1.25, 10],
  'gpt-5-mini': [0.25, 2],
  'gpt-5-nano': [0.05, 0.4],
  'gpt-5.4-nano': [0.2, 1.25],
  'gpt-4.1-nano': [0.1, 0.4],

  // Anthropic (https://www.anthropic.com/pricing). Claude Haiku 5.5 is
  // priced for prompts up to 100K tokens; the higher long-prompt tier is not
  // modelled. Retired ids are omitted so they can never be picked as a default.
  'claude-fable-5': [10, 50],
  'claude-fable-5-2': [8, 40],
  'claude-fable-5-1': [10, 50],
  'claude-opus-5-5': [4, 20],
  'claude-opus-5': [5, 25],
  'claude-opus-4-8': [5, 25],
  'claude-opus-4-7': [5, 25],
  'claude-opus-4-6': [5, 25],
  'claude-opus-4-5': [5, 25],
  'claude-opus-4-5-20251101': [5, 25],
  'claude-sonnet-5-5': [2, 10],
  'claude-sonnet-5': [2, 10],
  'claude-sonnet-4-6': [3, 15],
  'claude-haiku-5-5': [0.1, 0.5],
  'claude-haiku-4-5': [1, 5],
  'claude-haiku-4-5-20251001': [1, 5],

  // Google Gemini (https://ai.google.dev/pricing)
  'gemini-2.5-pro': [1.25, 10],
  'gemini-2.5-flash': [0.3, 2.5],
  'gemini-2.5-flash-lite': [0.1, 0.4],
  'gemini-2.0-flash': [0.1, 0.4],
  'gemini-2.0-flash-lite': [0.075, 0.3],

  // xAI (https://docs.x.ai/docs/models)
  'grok-4': [3, 15],
  'grok-4.3': [1.25, 2.5],
  'grok-4-1-fast-reasoning': [0.6, 4],
  'grok-4-1-fast-non-reasoning': [0.2, 0.5],
  'grok-3': [3, 15],
  'grok-3-mini': [0.3, 0.5],
  'grok-2-1212': [2, 10],
  'grok-2-vision-1212': [2, 10],
};

/**
 * Pick the cheapest model among `candidates` that has a known price.
 *
 * Ranking is by input price first, output price as the tie-breaker.
 * Candidates without a pricing-table entry are ignored — an unknown
 * model cannot be compared and must never be chosen as a default.
 * Returns `undefined` when none of the candidates are priced, letting
 * the caller keep its existing default rather than guess.
 */
export function cheapestModel(candidates: readonly string[]): string | undefined {
  let best: string | undefined;
  let bestPrice: [number, number] | undefined;
  for (const model of candidates) {
    const price = MODEL_PRICING_USD_PER_M[model];
    if (!price) continue;
    if (
      bestPrice === undefined ||
      price[0] < bestPrice[0] ||
      (price[0] === bestPrice[0] && price[1] < bestPrice[1])
    ) {
      best = model;
      bestPrice = price;
    }
  }
  return best;
}

/**
 * Compute USD cost for a completion. Returns null when the model is not in
 * the pricing table; callers should render that as a "?" rather than $0.
 */
export function calculateCost(model: string, usage: LLMUsage): number | null {
  const pricing = MODEL_PRICING_USD_PER_M[model];
  if (!pricing) return null;
  const [inputPerM, outputPerM] = pricing;
  return (usage.inputTokens * inputPerM + usage.outputTokens * outputPerM) / 1_000_000;
}

/**
 * Format the per-call usage footer rendered under the bot's reply, e.g.
 *   `-# 123 in / 456 out · ~$0.001234`
 *
 * `-#` is Discord's small-text prefix so the footer renders muted under the
 * main reply. Returns empty string when usage is null (no metadata).
 *
 * @param unknownCostLabel - already-localised text shown in place of the
 *   price when the model is absent from the pricing table. Passed in
 *   rather than resolved here: `infra/` has no translator, and the
 *   caller owns the display locale.
 */
export function formatUsageFooter(
  model: string,
  usage: LLMUsage | null,
  unknownCostLabel: string,
): string {
  if (!usage) return '';
  const cost = calculateCost(model, usage);
  const costStr = cost === null ? unknownCostLabel : `~$${cost.toFixed(6)}`;
  return `-# ${usage.inputTokens} in / ${usage.outputTokens} out · ${costStr}`;
}
