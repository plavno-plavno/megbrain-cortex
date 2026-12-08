import { createAnthropic } from '@ai-sdk/anthropic';
import { createDeepSeek } from '@ai-sdk/deepseek';
import { createOpenAI } from '@ai-sdk/openai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import type { LanguageModel } from 'ai';
import type { LlmConnection } from './llm-connection.entity';

/** Модель AI SDK для подключения LLM; ключ передаётся только сюда (как `providerClient` в runtime core). */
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
