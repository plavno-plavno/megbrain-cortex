import { createAnthropic } from '@ai-sdk/anthropic';
import { createDeepSeek } from '@ai-sdk/deepseek';
import { createOpenAI } from '@ai-sdk/openai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import type { LanguageModel } from 'ai';
import type { LlmConnection } from './llm-connection.entity';

/** AI SDK model for an LLM connection; the key is passed only here (like `providerClient` in runtime core). */
export function languageModelOf(
  c: Pick<LlmConnection, 'id' | 'kind' | 'baseUrl'>,
  modelId: string,
  apiKey: string | undefined,
): LanguageModel {
  switch (c.kind) {
    case 'deepseek':
      return createDeepSeek({ apiKey: apiKey ?? '', baseURL: c.baseUrl })(
        modelId,
      );
    case 'openai':
      return createOpenAI({ apiKey: apiKey ?? '', baseURL: c.baseUrl }).chat(
        modelId,
      );
    case 'anthropic':
      return createAnthropic({ apiKey: apiKey ?? '', baseURL: c.baseUrl })(
        modelId,
      );
    default:
      return createOpenAICompatible({
        name: c.id,
        baseURL: c.baseUrl,
        includeUsage: true,
        ...(apiKey ? { apiKey } : {}),
      }).chatModel(modelId);
  }
}
