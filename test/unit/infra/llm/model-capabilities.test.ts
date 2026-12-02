import { describe, expect, it } from 'vitest';

import {
  anthropicThinksByDefault,
  anthropicWebSearchToolType,
  modelHonorsTemperature,
  openaiAcceptsTemperature,
} from '../../../../src/infra/llm/model-capabilities';

describe('openaiAcceptsTemperature', () => {
  it.each(['gpt-4o', 'gpt-4o-mini', 'gpt-4.1-nano', 'gpt-3.5-turbo', 'chatgpt-4o-latest'])(
    'accepts temperature on %s',
    (model) => {
      expect(openaiAcceptsTemperature(model)).toBe(true);
    },
  );

  it.each(['gpt-5', 'gpt-5-nano', 'gpt-5.1-mini', 'o3', 'o4-mini', 'gpt-unreleased'])(
    'omits temperature on %s',
    (model) => {
      expect(openaiAcceptsTemperature(model)).toBe(false);
    },
  );
});

describe('anthropicThinksByDefault', () => {
  it.each([
    'claude-fable-5-2',
    'claude-fable-5',
    'claude-opus-5-5',
    'claude-opus-5',
    'claude-sonnet-5-5',
    'claude-sonnet-5',
    'claude-haiku-5-5',
  ])('treats %s as thinking by default', (model) => {
    expect(anthropicThinksByDefault(model)).toBe(true);
  });

  it.each([
    'claude-opus-4-8',
    'claude-opus-4-7',
    'claude-sonnet-4-6',
    'claude-haiku-4-5-20251001',
    'claude-unreleased-x',
  ])('treats %s as answering without thinking', (model) => {
    expect(anthropicThinksByDefault(model)).toBe(false);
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
  it('never applies temperature to Anthropic models', () => {
    expect(modelHonorsTemperature('anthropic', 'claude-sonnet-4-6')).toBe(false);
    expect(modelHonorsTemperature('anthropic', 'claude-opus-5-5')).toBe(false);
  });

  it('follows the OpenAI allowlist for OpenAI models', () => {
    expect(modelHonorsTemperature('openai', 'gpt-4o')).toBe(true);
    expect(modelHonorsTemperature('openai', 'gpt-5-nano')).toBe(false);
  });

  it('always applies temperature for other providers', () => {
    expect(modelHonorsTemperature('xai', 'grok-4-1-fast-non-reasoning')).toBe(true);
    expect(modelHonorsTemperature('gemini', 'gemini-2.5-flash-lite')).toBe(true);
  });
});
