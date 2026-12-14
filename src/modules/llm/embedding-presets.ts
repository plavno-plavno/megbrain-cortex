import type { EmbeddingPresetId } from '@megabrain/contracts/cortex';

export interface EmbeddingPresetModel {
  readonly id: string;
  readonly label: string;
  readonly defaultDimensions: number;
}

export interface EmbeddingPresetSpec {
  readonly id: EmbeddingPresetId;
  readonly label: string;
  readonly baseUrl: string;
  readonly requiresKey: boolean;
  readonly models: readonly EmbeddingPresetModel[];
}

/**
 * Curated OpenAI-compatible embedding provider presets (`embedding-model-settings`).
 * Administrators only need to pick a preset + model and supply an API token.
 */
export const EMBEDDING_PRESETS: readonly EmbeddingPresetSpec[] = [
  {
    id: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    requiresKey: true,
    models: [
      {
        id: 'text-embedding-3-small',
        label: 'text-embedding-3-small (1536)',
        defaultDimensions: 1536,
      },
      {
        id: 'text-embedding-3-large',
        label: 'text-embedding-3-large (3072)',
        defaultDimensions: 3072,
      },
    ],
  },
  {
    id: 'voyage',
    label: 'Voyage AI',
    baseUrl: 'https://api.voyageai.com/v1',
    requiresKey: true,
    models: [
      {
        id: 'voyage-3-large',
        label: 'voyage-3-large (1024)',
        defaultDimensions: 1024,
      },
      {
        id: 'voyage-3.5',
        label: 'voyage-3.5 (1024)',
        defaultDimensions: 1024,
      },
      {
        id: 'voyage-multilingual-2',
        label: 'voyage-multilingual-2 (1024)',
        defaultDimensions: 1024,
      },
    ],
  },
  {
    id: 'cohere',
    label: 'Cohere',
    baseUrl: 'https://api.cohere.ai/compatibility/v1',
    requiresKey: true,
    models: [
      {
        id: 'embed-multilingual-v3.0',
        label: 'embed-multilingual-v3.0 (1024)',
        defaultDimensions: 1024,
      },
      {
        id: 'embed-v4.0',
        label: 'embed-v4.0 (1536)',
        defaultDimensions: 1536,
      },
    ],
  },
  {
    id: 'jina',
    label: 'Jina AI',
    baseUrl: 'https://api.jina.ai/v1',
    requiresKey: true,
    models: [
      {
        id: 'jina-embeddings-v3',
        label: 'jina-embeddings-v3 (1024)',
        defaultDimensions: 1024,
      },
    ],
  },
  {
    id: 'mistral',
    label: 'Mistral AI',
    baseUrl: 'https://api.mistral.ai/v1',
    requiresKey: true,
    models: [
      {
        id: 'mistral-embed',
        label: 'mistral-embed (1024)',
        defaultDimensions: 1024,
      },
    ],
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    requiresKey: true,
    models: [
      {
        id: 'openai/text-embedding-3-small',
        label: 'openai/text-embedding-3-small (1536)',
        defaultDimensions: 1536,
      },
      {
        id: 'openai/text-embedding-3-large',
        label: 'openai/text-embedding-3-large (3072)',
        defaultDimensions: 3072,
      },
    ],
  },
] as const;

export const EMBEDDING_PRESET_MAP: Readonly<
  Record<EmbeddingPresetId, EmbeddingPresetSpec>
> = Object.fromEntries(EMBEDDING_PRESETS.map((p) => [p.id, p])) as Record<
  EmbeddingPresetId,
  EmbeddingPresetSpec
>;
