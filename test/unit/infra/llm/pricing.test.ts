import { describe, expect, it } from 'vitest';

import { calculateCost, cheapestModel, formatUsageFooter } from '../../../../src/infra/llm';

describe('cheapestModel', () => {
  it('picks the lowest input-priced model among priced candidates', () => {
    // gpt-5-nano [0.05, 0.4] is cheaper than gpt-4o [2.5, 10] and gpt-5-mini [0.25, 2].
    expect(cheapestModel(['gpt-4o', 'gpt-5-nano', 'gpt-5-mini'])).toBe('gpt-5-nano');
  });

  it('uses output price as the tie-breaker when input prices match', () => {
    // gemini-2.5-flash-lite [0.1, 0.4] and claude-haiku-5-5 [0.1, 0.5] tie on input;
    // the lower output price wins regardless of order.
    expect(cheapestModel(['claude-haiku-5-5', 'gemini-2.5-flash-lite'])).toBe(
      'gemini-2.5-flash-lite',
    );
    expect(cheapestModel(['gemini-2.5-flash-lite', 'claude-haiku-5-5'])).toBe(
      'gemini-2.5-flash-lite',
    );
  });

  it('picks the cheapest current Claude model from a live Anthropic list', () => {
    expect(
      cheapestModel([
        'claude-fable-5-2',
        'claude-haiku-4-5',
        'claude-haiku-5-5',
        'claude-opus-5-5',
        'claude-sonnet-5-5',
      ]),
    ).toBe('claude-haiku-5-5');
  });

  it('ignores candidates with no known price', () => {
    expect(cheapestModel(['totally-unknown-model', 'gpt-5-nano'])).toBe('gpt-5-nano');
  });

  it('returns undefined when no candidate is priced', () => {
    expect(cheapestModel(['unknown-a', 'unknown-b'])).toBeUndefined();
  });

  it('returns undefined for an empty candidate list', () => {
    expect(cheapestModel([])).toBeUndefined();
  });

  it('prices the seeded cheapest defaults so they are never "unknown model"', () => {
    // The DEFAULT_MODELS seed must have pricing entries, otherwise the
    // usage footer would render "?" for every fresh whitelist user.
    for (const model of [
      'grok-4-1-fast-non-reasoning',
      'gpt-5-nano',
      'claude-haiku-5-5',
      'gemini-2.5-flash-lite',
    ]) {
      expect(calculateCost(model, { inputTokens: 1_000_000, outputTokens: 0 })).not.toBeNull();
    }
  });
});

describe('calculateCost', () => {
  const perMillion = (model: string) =>
    [
      calculateCost(model, { inputTokens: 1_000_000, outputTokens: 0 }),
      calculateCost(model, { inputTokens: 0, outputTokens: 1_000_000 }),
    ] as const;

  it.each([
    ['claude-fable-5', 10, 50],
    ['claude-fable-5-2', 8, 40],
    ['claude-fable-5-1', 10, 50],
    ['claude-opus-5-5', 4, 20],
    ['claude-opus-5', 5, 25],
    ['claude-opus-4-8', 5, 25],
    ['claude-opus-4-7', 5, 25],
    ['claude-opus-4-6', 5, 25],
    ['claude-opus-4-5', 5, 25],
    ['claude-sonnet-5-5', 2, 10],
    ['claude-sonnet-5', 2, 10],
    ['claude-sonnet-4-6', 3, 15],
    ['claude-haiku-5-5', 0.1, 0.5],
    ['claude-haiku-4-5', 1, 5],
  ])('prices %s at $%s in / $%s out per million tokens', (model, input, output) => {
    const [inCost, outCost] = perMillion(model);
    expect(inCost).toBeCloseTo(input);
    expect(outCost).toBeCloseTo(output);
  });

  it.each([
    'claude-3-haiku-20240307',
    'claude-opus-4-0',
    'claude-opus-4-1',
    'claude-opus-4-1-20250805',
    'claude-opus-4-20250514',
    'claude-sonnet-4-0',
    'claude-sonnet-4-20250514',
    'claude-sonnet-4-5',
    'claude-sonnet-4-5-20250929',
  ])('leaves the retired %s unpriced so it is never chosen as a default', (model) => {
    expect(calculateCost(model, { inputTokens: 1, outputTokens: 1 })).toBeNull();
  });
});

describe('formatUsageFooter', () => {
  const usage = { inputTokens: 1000, outputTokens: 200 };

  it('renders the computed cost for a priced model', () => {
    const footer = formatUsageFooter('gpt-5-nano', usage, 'UNKNOWN');
    expect(footer).toContain('1000 in / 200 out');
    expect(footer).not.toContain('UNKNOWN');
  });

  it('uses the caller-supplied label for an unpriced model', () => {
    // `infra/` has no translator, so the copy must arrive already
    // localised — the previous inline zh-TW literal shipped Chinese to
    // every locale.
    expect(formatUsageFooter('some-brand-new-model', usage, 'UNKNOWN')).toContain('UNKNOWN');
  });

  it('returns an empty footer when the provider reported no usage', () => {
    expect(formatUsageFooter('gpt-5-nano', null, 'UNKNOWN')).toBe('');
  });
});
