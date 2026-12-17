import { describe, expect, it } from "vitest";
import {
  toRerankerDraft,
  validateRerankerDraft,
  type LlmView,
  type RerankerAdminView,
} from "./llm-settings";

const PRESETS: RerankerAdminView["presets"] = [
  {
    id: "cohere",
    label: "Cohere",
    baseUrl: "https://api.cohere.com/v2",
    requiresKey: true,
    models: [
      { id: "rerank-v3.5", label: "rerank-v3.5" },
      { id: "rerank-multilingual-v3.0", label: "rerank-multilingual-v3.0" },
    ],
  },
  {
    id: "jina",
    label: "Jina AI",
    baseUrl: "https://api.jina.ai/v1",
    requiresKey: true,
    models: [{ id: "jina-reranker-v2-base-multilingual", label: "jina-reranker-v2-base-multilingual" }],
  },
];

const BASE_VIEW: RerankerAdminView = {
  enabled: false,
  mode: "preset",
  preset: "cohere",
  baseUrl: "https://api.cohere.com/v2",
  topN: 25,
  hasKey: false,
  presets: PRESETS,
};

const OPEN_CONN: LlmView = {
  id: "vllm-rr",
  title: "vLLM Reranker",
  kind: "openai-compatible",
  baseUrl: "http://vllm.local/v1",
  hasKey: true,
  models: [{ id: "BAAI/bge-reranker-v2-m3" }],
  defaultModel: "BAAI/bge-reranker-v2-m3",
  isDefault: false,
  status: "open",
};

describe("RerankerSettings pure validation (Stage 5, Task 4.2)", () => {
  it("requires API key for external preset unless already saved in vault", () => {
    const draft = { ...toRerankerDraft(BASE_VIEW), enabled: true };
    const missing = validateRerankerDraft(draft, BASE_VIEW, []);
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.errors.apiKey).toBeTruthy();

    const okNewKey = validateRerankerDraft({ ...draft, apiKey: "cohere-key-1" }, BASE_VIEW, []);
    expect(okNewKey).toEqual({
      ok: true,
      payload: {
        enabled: true,
        mode: "preset",
        preset: "cohere",
        model: "rerank-v3.5",
        topN: 25,
        apiKey: "cohere-key-1",
      },
    });

    const savedWithKey: RerankerAdminView = { ...BASE_VIEW, hasKey: true };
    const okExistingKey = validateRerankerDraft(draft, savedWithKey, []);
    expect(okExistingKey.ok).toBe(true);
    if (okExistingKey.ok) expect(okExistingKey.payload).not.toHaveProperty("apiKey");
  });

  it("supports local reranker without API key and validates topN range 1..100", () => {
    const localDraft = {
      ...toRerankerDraft(BASE_VIEW),
      enabled: true,
      mode: "local" as const,
      baseUrl: "http://reranker.internal:8081",
      model: "BAAI/bge-reranker-v2-m3",
      topN: "20",
    };
    const ok = validateRerankerDraft(localDraft, BASE_VIEW, []);
    expect(ok).toEqual({
      ok: true,
      payload: {
        enabled: true,
        mode: "local",
        baseUrl: "http://reranker.internal:8081",
        model: "BAAI/bge-reranker-v2-m3",
        topN: 20,
      },
    });

    const badTopN = validateRerankerDraft({ ...localDraft, topN: "250" }, BASE_VIEW, []);
    expect(badTopN.ok).toBe(false);
    if (!badTopN.ok) expect(badTopN.errors.topN).toBeTruthy();
  });

  it("validates existing open LLM connection mode", () => {
    const draft = {
      ...toRerankerDraft(BASE_VIEW),
      enabled: true,
      mode: "connection" as const,
      connectionId: "vllm-rr",
      model: "BAAI/bge-reranker-v2-m3",
    };
    expect(validateRerankerDraft(draft, BASE_VIEW, [OPEN_CONN]).ok).toBe(true);
    expect(validateRerankerDraft(draft, BASE_VIEW, [{ ...OPEN_CONN, status: "closed" }]).ok).toBe(false);
  });
});
