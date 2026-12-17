import type { RerankerPresetId } from '@megabrain/contracts/cortex';

export interface RerankerPresetModel {
  readonly id: string;
  readonly label: string;
}

export interface RerankerPresetSpec {
  readonly id: RerankerPresetId;
  readonly label: string;
  readonly baseUrl: string;
  readonly requiresKey: boolean;
  readonly models: readonly RerankerPresetModel[];
}

/**
 * Curated cross-encoder reranker provider presets (`reranker-model-settings`, Stage 5).
 * Administrators pick a preset + model and provide an API key (stored solely in OpenBao Vault).
 */
export const RERANKER_PRESETS: readonly RerankerPresetSpec[] = [
  {
    id: 'cohere',
    label: 'Cohere',
    baseUrl: 'https://api.cohere.com/v2',
    requiresKey: true,
    models: [
      { id: 'rerank-v3.5', label: 'rerank-v3.5 (мультиязычная)' },
      {
        id: 'rerank-multilingual-v3.0',
        label: 'rerank-multilingual-v3.0',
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
        id: 'jina-reranker-v2-base-multilingual',
        label: 'jina-reranker-v2-base-multilingual',
      },
    ],
  },
  {
    id: 'voyage',
    label: 'Voyage AI',
    baseUrl: 'https://api.voyageai.com/v1',
    requiresKey: true,
    models: [
      { id: 'rerank-2', label: 'rerank-2' },
      { id: 'rerank-2-lite', label: 'rerank-2-lite' },
    ],
  },
] as const;

export const RERANKER_PRESET_MAP: Readonly<
  Record<RerankerPresetId, RerankerPresetSpec>
> = Object.fromEntries(RERANKER_PRESETS.map((p) => [p.id, p])) as Record<
  RerankerPresetId,
  RerankerPresetSpec
>;
