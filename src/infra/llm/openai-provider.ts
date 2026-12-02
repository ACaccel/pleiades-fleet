/**
 * OpenAI LLM provider adapter.
 *
 * The whole request/response dance lives in
 * {@link OpenAICompatibleProvider}; this file is the OpenAI spec for it.
 * The SDK's default `baseURL` is the OpenAI API itself, so none is set,
 * the Responses API takes the `web_search_preview` tool, and `temperature`
 * goes only to models that accept it (see `model-capabilities.ts`).
 *
 * Contract tests in `test/contract/llm/openai.contract.test.ts` pin the
 * error translation.
 */
import type OpenAI from 'openai';

import { openaiAcceptsTemperature } from './model-capabilities';
import { OpenAICompatibleProvider, type OpenAICompatibleSpec } from './openai-compatible-provider';

const SPEC: OpenAICompatibleSpec = {
  name: 'openai',
  operation: 'OpenAIProvider.chat',
  webSearchTool: { type: 'web_search_preview' },
  acceptsTemperature: openaiAcceptsTemperature,
};

export class OpenAIProvider extends OpenAICompatibleProvider {
  public constructor(apiKey?: string, client?: OpenAI) {
    super(SPEC, apiKey, client);
  }
}
