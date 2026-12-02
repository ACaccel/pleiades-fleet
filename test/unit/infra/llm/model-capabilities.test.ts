import { describe, expect, it } from 'vitest';

import {
  anthropicAcceptsTemperature,
  anthropicWebSearchToolType,
  modelHonorsTemperature,
} from '../../../../src/infra/llm/model-capabilities';

describe('anthropicAcceptsTemperature', () => {
  it.each(['claude-opus-4-6', 'claude-opus-4-5', 'claude-sonnet-4-6', 'claude-haiku-4-5'])(
    'accepts temperature on %s',
    (model) => {
      expect(anthropicAcceptsTemperature(model)).toBe(true);
    },
  );

  it.each(['claude-haiku-4-5-20251001', 'claude-opus-4-5-20251101'])(
    'accepts temperature on the dated snapshot %s',
    (model) => {
      expect(anthropicAcceptsTemperature(model)).toBe(true);
    },
  );

  it.each([
    'claude-opus-4-7',
    'claude-opus-4-8',
    'claude-opus-5',
    'claude-opus-5-5',
    'claude-sonnet-5',
    'claude-sonnet-5-5',
    'claude-haiku-5-5',
    'claude-fable-5-1',
    'claude-fable-5-2',
  ])('omits temperature on %s, which rejects sampling parameters', (model) => {
    expect(anthropicAcceptsTemperature(model)).toBe(false);
  });

  it('omits temperature on a model this table has never seen', () => {
    expect(anthropicAcceptsTemperature('claude-opus-6')).toBe(false);
  });

  it('does not treat a longer id sharing an allowlisted prefix as allowlisted', () => {
    expect(anthropicAcceptsTemperature('claude-opus-4-6-fast')).toBe(false);
  });
});

describe('anthropicWebSearchToolType', () => {
  it.each([
    'claude-opus-4-6',
    'claude-opus-4-7',
    'claude-opus-4-8',
    'claude-opus-5',
    'claude-opus-5-5',
    'claude-sonnet-4-6',
    'claude-sonnet-5',
    'claude-sonnet-5-5',
    'claude-fable-5-1',
    'claude-fable-5-2',
  ])('uses the dynamic-filtering tool on %s', (model) => {
    expect(anthropicWebSearchToolType(model)).toBe('web_search_20260209');
  });

  it.each(['claude-haiku-5-5', 'claude-haiku-4-5', 'claude-haiku-4-5-20251001', 'claude-opus-4-5'])(
    'keeps the basic tool on %s',
    (model) => {
      expect(anthropicWebSearchToolType(model)).toBe('web_search_20250305');
    },
  );

  it('falls back to the basic tool for an unknown model', () => {
    expect(anthropicWebSearchToolType('claude-unreleased-x')).toBe('web_search_20250305');
  });
});

describe('modelHonorsTemperature', () => {
  it('follows the Anthropic allowlist for Anthropic models', () => {
    expect(modelHonorsTemperature('anthropic', 'claude-sonnet-4-6')).toBe(true);
    expect(modelHonorsTemperature('anthropic', 'claude-opus-5-5')).toBe(false);
  });

  it('always applies temperature for other providers', () => {
    expect(modelHonorsTemperature('openai', 'gpt-5-nano')).toBe(true);
    expect(modelHonorsTemperature('gemini', 'gemini-2.5-flash-lite')).toBe(true);
  });
});
