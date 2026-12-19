import { describe, expect, it } from "vitest";
import {
  requiresReindexConfirmation,
  toEmbeddingDraft,
  validateEmbeddingDraft,
  type EmbeddingAdminView,
  type LlmView,
} from "./llm-settings";

const PRESETS: EmbeddingAdminView["presets"] = [
  {
    id: "openai",
    label: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    requiresKey: true,
    models: [
      { id: "text-embedding-3-small", label: "text-embedding-3-small (1536)", defaultDimensions: 1536 },
      { id: "text-embedding-3-large", label: "text-embedding-3-large (3072)", defaultDimensions: 3072 },
    ],
  },
  {
    id: "voyage",
    label: "Voyage AI",
    baseUrl: "https://api.voyageai.com/v1",
    requiresKey: true,
    models: [{ id: "voyage-3-large", label: "voyage-3-large (1024)", defaultDimensions: 1024 }],
  },
];

const BASE_VIEW: EmbeddingAdminView = {
  enabled: false,
  mode: "preset",
  preset: "openai",
  baseUrl: "https://api.openai.com/v1",
  batchSize: 64,
  generation: 0,
  hasKey: false,
  presets: PRESETS,
};

const OPEN_CONN: LlmView = {
  id: "armada",
  title: "Armada",
  kind: "openai-compatible",
  baseUrl: "http://armada.local/v1",
  hasKey: true,
  models: [{ id: "bge-m3" }],
  defaultModel: "bge-m3",
  isDefault: true,
  status: "open",
};

describe("EmbeddingSettings pure validation & reindex confirmation (Task 5.2)", () => {
  it("validates external preset with token only and requires API key when none is stored", () => {
    const draft = { ...toEmbeddingDraft(BASE_VIEW), enabled: true };
    const missingKey = validateEmbeddingDraft(draft, BASE_VIEW, []);
    expect(missingKey.ok).toBe(false);
    if (!missingKey.ok) expect(missingKey.errors.apiKey).toBeTruthy();

    const withKey = validateEmbeddingDraft({ ...draft, apiKey: "sk-test-token" }, BASE_VIEW, []);
    expect(withKey).toEqual({
      ok: true,
      payload: {
        enabled: true,
        mode: "preset",
        preset: "openai",
        model: "text-embedding-3-small",
        dimensions: 1536,
        batchSize: 64,
        apiKey: "sk-test-token",
      },
    });
  });

  it("allows local OpenAI-compatible server without API key and validates dimensions 64..4000", () => {
    const localDraft = {
      ...toEmbeddingDraft(BASE_VIEW),
      enabled: true,
      mode: "local" as const,
      baseUrl: "http://tei.internal:8080/v1",
      model: "BAAI/bge-m3",
      dimensions: "1024",
      apiKey: "",
    };
    const ok = validateEmbeddingDraft(localDraft, BASE_VIEW, []);
    expect(ok).toEqual({
      ok: true,
      payload: {
        enabled: true,
        mode: "local",
        baseUrl: "http://tei.internal:8080/v1",
        model: "BAAI/bge-m3",
        dimensions: 1024,
        batchSize: 64,
      },
    });

    const ok512 = validateEmbeddingDraft({ ...localDraft, batchSize: "512" }, BASE_VIEW, []);
    expect(ok512.ok).toBe(true);
    const bad513 = validateEmbeddingDraft({ ...localDraft, batchSize: "513" }, BASE_VIEW, []);
    expect(bad513.ok).toBe(false);

    const badDims = validateEmbeddingDraft({ ...localDraft, dimensions: "5000" }, BASE_VIEW, []);
    expect(badDims.ok).toBe(false);
    if (!badDims.ok) expect(badDims.errors.dimensions).toBeTruthy();
  });

  it("triggers Confirm dialog only when active model/dimensions/baseUrl changes at generation >= 1", () => {
    const active: EmbeddingAdminView = {
      ...BASE_VIEW,
      enabled: true,
      model: "text-embedding-3-small",
      dimensions: 1536,
      generation: 1,
      hasKey: true,
    };
    const sameModelNewBatch = { ...toEmbeddingDraft(active), batchSize: "64" };
    expect(requiresReindexConfirmation(active, sameModelNewBatch, [OPEN_CONN])).toBe(false);

    const changedModel = { ...toEmbeddingDraft(active), model: "text-embedding-3-large", dimensions: "3072" };
    expect(requiresReindexConfirmation(active, changedModel, [OPEN_CONN])).toBe(true);

    // Initial enable (generation 0) does NOT require reindex confirmation
    expect(requiresReindexConfirmation(BASE_VIEW, { ...toEmbeddingDraft(BASE_VIEW), enabled: true }, [OPEN_CONN])).toBe(false);
  });

  it("validates connection mode requiring an open LLM connection", () => {
    const draft = {
      ...toEmbeddingDraft(BASE_VIEW),
      enabled: true,
      mode: "connection" as const,
      connectionId: "armada",
      model: "bge-m3",
      dimensions: "1024",
    };
    expect(validateEmbeddingDraft(draft, BASE_VIEW, [OPEN_CONN]).ok).toBe(true);
    expect(validateEmbeddingDraft(draft, BASE_VIEW, [{ ...OPEN_CONN, status: "closed" }]).ok).toBe(false);
  });
});
