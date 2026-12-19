import {
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';
import { z } from 'zod';
import {
  EmbeddingModelMode,
  EmbeddingPresetId,
  HarnessEngines,
  LlmProviderKind,
  RerankerModelMode,
  RerankerPresetId,
  type InternalEmbeddingConfig,
  type InternalRerankerConfig,
  type LlmConnectionInfo,
} from '@megabrain/contracts/cortex';
import { AuditService } from '@modules/audit/audit.service';
import { VaultKv } from '@modules/mailbox/vault-kv';
import { OutboxService } from '@modules/outbox/outbox.service';
import { PolicyVersionService } from '@modules/policy/policy-version.service';
import type { LanguageModel } from 'ai';
import {
  EMBEDDING_PRESET_MAP,
  EMBEDDING_PRESETS,
  type EmbeddingPresetSpec,
} from './embedding-presets';
import {
  RERANKER_PRESET_MAP,
  RERANKER_PRESETS,
  type RerankerPresetSpec,
} from './reranker-presets';
import { LlmConnection, type LlmModel } from './llm-connection.entity';
import { languageModelOf } from './llm-client';
import { SystemSetting } from './system-setting.entity';

export {
  EMBEDDING_PRESET_MAP,
  EMBEDDING_PRESETS,
  RERANKER_PRESET_MAP,
  RERANKER_PRESETS,
};
export const EMBEDDING_KEY = 'llm.embedding_model';
export const EMBEDDING_SECRET_PATH = 'megabrain/llm/embedding';
export const EMBEDDING_SECRET_REF = `${EMBEDDING_SECRET_PATH}#apiKey`;
export const RERANKER_KEY = 'llm.reranker_model';
export const RERANKER_SECRET_PATH = 'megabrain/llm/reranker';
export const RERANKER_SECRET_REF = `${RERANKER_SECRET_PATH}#apiKey`;
const MAX_EMBEDDING_PROBE_BYTES = 512 * 1024;

/** Provider API key in vault; cortex stores only the `path#apiKey` reference. */
export const llmSecretPath = (id: string) => `megabrain/llm/${id}`;

/** Default API URL for the provider kind (required for OpenAI-compatible providers). */
export const LLM_DEFAULT_URL: Record<LlmProviderKind, string | null> = {
  deepseek: 'https://api.deepseek.com/v1',
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com/v1',
  'openai-compatible': null,
};

export const LLM_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/;

const ENGINES_KEY = 'llm.harness_engines';

/** Setting key: built-in cortex assistant model (agent builder). */
const HARNESS_KEY = 'llm.harness_model';
const HarnessModel = z.object({
  provider: z.string().regex(LLM_ID),
  id: z.string().min(1).max(200),
});
export type HarnessModelRef = z.infer<typeof HarnessModel>;

const Model = z.object({
  id: z.string().trim().min(1).max(200),
  label: z.string().trim().max(200).optional(),
  costMultiplier: z.number().min(0.1).max(100).optional(),
});

const Create = z.object({
  id: z.string().regex(LLM_ID),
  title: z.string().trim().min(1).max(200),
  kind: LlmProviderKind,
  baseUrl: z.url().max(1000).optional(),
  apiKey: z.string().max(4000).optional(),
  models: z.array(Model).max(200).default([]),
  defaultModel: z.string().max(200).nullable().optional(),
  isDefault: z.boolean().default(false),
});

const Update = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  baseUrl: z.url().max(1000).optional(),
  /** New key replaces the existing one in vault; empty string removes the key. */
  apiKey: z.string().max(4000).optional(),
  models: z.array(Model).max(200).optional(),
  defaultModel: z.string().max(200).nullable().optional(),
  isDefault: z.boolean().optional(),
  status: z.enum(['open', 'closed']).optional(),
});

const Probe = z.object({
  kind: LlmProviderKind,
  baseUrl: z.url().max(1000).optional(),
  apiKey: z.string().max(4000).optional(),
  /** Saved connection check: key is fetched from vault if a new one is not provided. */
  id: z.string().regex(LLM_ID).optional(),
});

function parse<T>(schema: z.ZodType<T>, raw: unknown): T {
  const r = schema.safeParse(raw);
  if (!r.success)
    throw new UnprocessableEntityException({
      code: 'invalid_llm_connection',
      message: 'invalid LLM connection',
      errors: r.error.issues.map((i) => ({
        path: i.path.join('.'),
        message: i.message,
      })),
    });
  return r.data;
}

const cleanKey = (k: string | undefined) =>
  k?.trim().replace(/^Bearer\s+/i, '') || undefined;

export interface ProbeResult {
  ok: boolean;
  models: LlmModel[];
  /** Failure reason without key or response body: HTTP status code or network error. */
  error?: string;
}

export interface StoredEmbeddingSetting {
  enabled: boolean;
  mode: EmbeddingModelMode;
  preset?: EmbeddingPresetId;
  baseUrl?: string;
  connectionId?: string;
  model?: string;
  dimensions?: number;
  batchSize: number;
  secretRef?: string | null;
  generation: number;
}

export interface EmbeddingAdminView {
  enabled: boolean;
  mode: EmbeddingModelMode;
  preset?: EmbeddingPresetId;
  baseUrl?: string;
  connectionId?: string;
  model?: string;
  dimensions?: number;
  batchSize: number;
  generation: number;
  hasKey: boolean;
  connectionClosed?: boolean;
  presets: readonly EmbeddingPresetSpec[];
}

export interface EmbeddingProbeResult {
  ok: boolean;
  dimensions?: number;
  latencyMs: number;
  error?: string;
}

export interface StoredRerankerSetting {
  enabled: boolean;
  mode: RerankerModelMode;
  preset?: RerankerPresetId;
  baseUrl?: string;
  connectionId?: string;
  model?: string;
  topN: number;
  secretRef?: string | null;
}

export interface RerankerAdminView {
  enabled: boolean;
  mode: RerankerModelMode;
  preset?: RerankerPresetId;
  baseUrl?: string;
  connectionId?: string;
  model?: string;
  topN: number;
  hasKey: boolean;
  connectionClosed?: boolean;
  presets: readonly RerankerPresetSpec[];
}

export interface RerankerProbeResult {
  ok: boolean;
  resultsCount?: number;
  latencyMs: number;
  error?: string;
}

const DEFAULT_RERANKER_SETTING: StoredRerankerSetting = {
  enabled: false,
  mode: 'preset',
  topN: 25,
  secretRef: null,
};

const RerankerUpdate = z.object({
  enabled: z.boolean(),
  mode: RerankerModelMode.default('preset'),
  preset: RerankerPresetId.optional(),
  baseUrl: z.url().max(1000).optional(),
  connectionId: z.string().regex(LLM_ID).optional(),
  model: z.string().trim().min(1).max(200).optional(),
  topN: z.number().int().min(1).max(50).default(25),
  apiKey: z.string().max(4000).optional(),
});

const RerankerProbe = z.object({
  mode: RerankerModelMode.default('preset'),
  preset: RerankerPresetId.optional(),
  baseUrl: z.url().max(1000).optional(),
  connectionId: z.string().regex(LLM_ID).optional(),
  model: z.string().trim().min(1).max(200),
  apiKey: z.string().max(4000).optional(),
});

const EmbeddingUpdate = z.object({
  enabled: z.boolean(),
  mode: EmbeddingModelMode.default('preset'),
  preset: EmbeddingPresetId.optional(),
  baseUrl: z.url().max(1000).optional(),
  connectionId: z.string().regex(LLM_ID).optional(),
  model: z.string().trim().min(1).max(200).optional(),
  dimensions: z.number().int().min(64).max(4000).optional(),
  batchSize: z.number().int().min(1).max(512).default(64),
  /** Write-only API key: omit to preserve existing secret, empty string removes it. */
  apiKey: z.string().max(4000).optional(),
});

const EmbeddingProbe = z.object({
  mode: EmbeddingModelMode,
  preset: EmbeddingPresetId.optional(),
  baseUrl: z.url().max(1000).optional(),
  connectionId: z.string().regex(LLM_ID).optional(),
  model: z.string().trim().min(1).max(200),
  dimensions: z.number().int().min(64).max(4000).optional(),
  apiKey: z.string().max(4000).optional(),
});

const DEFAULT_EMBEDDING_SETTING: StoredEmbeddingSetting = {
  enabled: false,
  mode: 'preset',
  preset: 'openai',
  batchSize: 64,
  secretRef: null,
  generation: 0,
};

/** LLM connections in system settings: keys live in vault, runtime receives references only. */
@Injectable()
export class LlmService {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly vault: VaultKv,
    private readonly audit: AuditService,
    @Optional() private readonly outbox?: OutboxService,
    @Optional() private readonly policy?: PolicyVersionService,
  ) {}

  async engines(): Promise<HarnessEngines> {
    const row = await this.ds
      .getRepository(SystemSetting)
      .findOneBy({ key: ENGINES_KEY });
    return row
      ? HarnessEngines.parse(row.value)
      : { defaultEngine: 'megabrain', overrides: {} };
  }

  async setEngines(raw: unknown, actor: string): Promise<HarnessEngines> {
    const parsed = HarnessEngines.safeParse(raw);
    if (!parsed.success)
      throw new UnprocessableEntityException({
        code: 'invalid_harness_engines',
        message: 'Invalid harness engine settings',
        errors: parsed.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      });
    const value = parsed.data;
    await this.ds.transaction(async (m) => {
      await m
        .getRepository(SystemSetting)
        .save({ key: ENGINES_KEY, value, updatedBy: actor });
      await this.audit.record(m, {
        actor,
        action: 'llm.harness_engines_set',
        subjectType: 'system_setting',
        subjectId: ENGINES_KEY,
        details: value,
      });
    });
    return value;
  }

  private get repo() {
    return this.ds.getRepository(LlmConnection);
  }

  list() {
    return this.repo.find({ order: { isDefault: 'DESC', title: 'ASC' } });
  }

  async get(id: string) {
    const c = await this.repo.findOneBy({ id });
    if (!c)
      throw new NotFoundException({
        code: 'not_found',
        message: 'LLM connection not found',
      });
    return c;
  }

  /** Open connections with models for model selection in the agent builder. */
  async models() {
    const open = await this.repo.find({
      where: { status: 'open' },
      order: { isDefault: 'DESC', title: 'ASC' },
    });
    return open.flatMap((c) =>
      c.models.map((m) => ({
        provider: c.id,
        id: m.id,
        label: m.label || m.id,
        hint: c.title,
        isDefault: c.isDefault && c.defaultModel === m.id,
      })),
    );
  }

  private requireVault() {
    if (!this.vault.configured)
      throw new ServiceUnavailableException({
        code: 'secret_store_disabled',
        message: 'secret store is not configured',
      });
  }

  private resolveUrl(kind: LlmProviderKind, baseUrl?: string) {
    const url = (baseUrl ?? LLM_DEFAULT_URL[kind])?.replace(/\/+$/, '');
    if (!url)
      throw new UnprocessableEntityException({
        code: 'invalid_llm_connection',
        message: 'baseUrl is required for an OpenAI-compatible provider',
        errors: [{ path: 'baseUrl', message: 'required' }],
      });
    return url;
  }

  private checkDefaultModel(models: LlmModel[], defaultModel?: string | null) {
    if (defaultModel && !models.some((m) => m.id === defaultModel))
      throw new UnprocessableEntityException({
        code: 'invalid_llm_connection',
        message: 'default model is not in the model list',
        errors: [{ path: 'defaultModel', message: 'not in models' }],
      });
  }

  /** Only one connection can be the default: clear the flag on others before setting it. */
  private async clearDefault(m: EntityManager, except: string) {
    await m
      .createQueryBuilder()
      .update(LlmConnection)
      .set({ isDefault: false })
      .where('"isDefault" AND id <> :except', { except })
      .execute();
  }

  async create(raw: unknown, actor: string) {
    const input = parse(Create, raw);
    const baseUrl = this.resolveUrl(input.kind, input.baseUrl);
    this.checkDefaultModel(input.models, input.defaultModel);
    if (await this.repo.existsBy({ id: input.id }))
      throw new ConflictException({
        code: 'llm_connection_exists',
        message: `LLM connection ${input.id} already exists`,
      });
    const key = cleanKey(input.apiKey);
    if (key) {
      this.requireVault();
      await this.vault.put(llmSecretPath(input.id), { apiKey: key });
    }
    try {
      return await this.ds.transaction(async (m) => {
        if (input.isDefault) await this.clearDefault(m, input.id);
        const c = m.create(LlmConnection, {
          id: input.id,
          title: input.title,
          kind: input.kind,
          baseUrl,
          secretRef: key ? `${llmSecretPath(input.id)}#apiKey` : null,
          models: input.models,
          defaultModel: input.defaultModel ?? input.models[0]?.id ?? null,
          isDefault: input.isDefault,
          status: 'open',
        });
        await m.save(c);
        await this.audit.record(m, {
          actor,
          action: 'llm.connection_created',
          subjectType: 'llm_connection',
          subjectId: c.id,
          details: {
            kind: c.kind,
            baseUrl: c.baseUrl,
            hasKey: !!key,
            models: c.models.map((x) => x.id),
            isDefault: c.isDefault,
          },
        });
        return c;
      });
    } catch (e) {
      if (key)
        await this.vault.remove(llmSecretPath(input.id)).catch(() => undefined);
      throw e;
    }
  }

  async update(id: string, raw: unknown, actor: string) {
    const input = parse(Update, raw);
    const c = await this.get(id);
    const models = input.models ?? c.models;
    const defaultModel =
      input.defaultModel !== undefined
        ? input.defaultModel
        : models.some((m) => m.id === c.defaultModel)
          ? c.defaultModel
          : (models[0]?.id ?? null);
    this.checkDefaultModel(models, defaultModel);
    let keyChange: 'rotated' | 'removed' | null = null;
    if (input.apiKey !== undefined) {
      const key = cleanKey(input.apiKey);
      this.requireVault();
      if (key) {
        await this.vault.put(llmSecretPath(id), { apiKey: key });
        keyChange = 'rotated';
      } else {
        await this.vault.remove(llmSecretPath(id)).catch(() => undefined);
        keyChange = 'removed';
      }
    }
    return this.ds.transaction(async (m) => {
      if (input.isDefault) await this.clearDefault(m, id);
      const before = { ...c };
      Object.assign(c, {
        title: input.title ?? c.title,
        baseUrl: input.baseUrl
          ? this.resolveUrl(c.kind, input.baseUrl)
          : c.baseUrl,
        models,
        defaultModel,
        isDefault: input.isDefault ?? c.isDefault,
        status: input.status ?? c.status,
        secretRef:
          keyChange === 'rotated'
            ? `${llmSecretPath(id)}#apiKey`
            : keyChange === 'removed'
              ? null
              : c.secretRef,
      });
      await m.save(c);
      const changed = (
        ['title', 'baseUrl', 'defaultModel', 'isDefault', 'status'] as const
      ).filter((k) => before[k] !== c[k]);
      if (JSON.stringify(before.models) !== JSON.stringify(c.models))
        changed.push('models' as never);
      await this.audit.record(m, {
        actor,
        action: 'llm.connection_updated',
        subjectType: 'llm_connection',
        subjectId: id,
        details: { changed, key: keyChange },
      });
      if (before.status !== 'closed' && c.status === 'closed') {
        await this.notifyIfLinkedEmbeddingAffected(m, id);
        await this.notifyIfLinkedRerankerAffected(m, id);
      }
      return c;
    });
  }

  async remove(id: string, actor: string) {
    const c = await this.get(id);
    await this.ds.transaction(async (m) => {
      await m.delete(LlmConnection, { id });
      await this.audit.record(m, {
        actor,
        action: 'llm.connection_removed',
        subjectType: 'llm_connection',
        subjectId: id,
        details: { kind: c.kind, baseUrl: c.baseUrl },
      });
      await this.notifyIfLinkedEmbeddingAffected(m, id);
      await this.notifyIfLinkedRerankerAffected(m, id);
    });
    if (c.secretRef)
      await this.vault.remove(llmSecretPath(id)).catch(() => undefined);
  }

  /**
   * Connection check: queries the provider's model list using the supplied key or the vault key for `id`.
   * The response contains neither the key nor the provider response body.
   */
  async probe(raw: unknown): Promise<ProbeResult> {
    const input = parse(Probe, raw);
    let key = cleanKey(input.apiKey);
    let baseUrl = input.baseUrl;
    if (input.id) {
      const c = await this.get(input.id);
      baseUrl ??= c.baseUrl;
      if (!key && c.secretRef) {
        this.requireVault();
        key = (await this.vault.get(llmSecretPath(c.id)))?.apiKey;
      }
    }
    const url = this.resolveUrl(input.kind, baseUrl);
    const headers: Record<string, string> =
      input.kind === 'anthropic'
        ? {
            'anthropic-version': '2023-06-01',
            ...(key ? { 'x-api-key': key } : {}),
          }
        : key
          ? { authorization: `Bearer ${key}` }
          : {};
    let res: Response;
    try {
      res = await fetch(`${url}/models`, {
        headers,
        signal: AbortSignal.timeout(10_000),
      });
    } catch (e) {
      const name = e instanceof Error ? e.name : 'Error';
      return {
        ok: false,
        models: [],
        error: name === 'TimeoutError' ? 'timeout' : 'unreachable',
      };
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      return {
        ok: false,
        models: [],
        error:
          res.status === 401 || res.status === 403
            ? 'unauthorized'
            : `http_${res.status}`,
      };
    }
    const body = (await res.json().catch(() => null)) as {
      data?: { id?: unknown; display_name?: unknown }[];
    } | null;
    const models = (body?.data ?? [])
      .filter((m) => typeof m.id === 'string' && m.id)
      .slice(0, 200)
      .map((m) => ({
        id: String(m.id),
        ...(typeof m.display_name === 'string'
          ? { label: m.display_name }
          : {}),
      }))
      .sort((a, b) => a.id.localeCompare(b.id));
    return { ok: true, models };
  }

  /** Runtime entry (`LlmConnectionInfo`): key reference only, no value. */
  info(c: LlmConnection): LlmConnectionInfo {
    return {
      id: c.id,
      kind: c.kind,
      baseUrl: c.baseUrl,
      auth: c.secretRef
        ? { mode: 'api_key', secretRef: c.secretRef }
        : { mode: 'none' },
      models: c.models,
      isDefault: c.isDefault,
      defaultModel: c.defaultModel,
      status: c.status,
    };
  }

  /**
   * Built-in cortex assistant model: from the setting, or the default model of the primary connection if unset.
   * `source` indicates where it came from; `null` if no model is configured (neither setting nor primary connection with a model).
   */
  async harnessModel(): Promise<{
    model: HarnessModelRef | null;
    source: 'setting' | 'default' | null;
  }> {
    const row = await this.ds
      .getRepository(SystemSetting)
      .findOneBy({ key: HARNESS_KEY });
    const set = HarnessModel.safeParse(row?.value);
    if (set.success) return { model: set.data, source: 'setting' };
    const def = await this.repo.findOneBy({ isDefault: true, status: 'open' });
    const id = def?.defaultModel ?? def?.models[0]?.id;
    return def && id
      ? { model: { provider: def.id, id }, source: 'default' }
      : { model: null, source: null };
  }

  /** Sets the assistant model; `null` resets to default. The connection must be open and the model from its list. */
  async setHarnessModel(raw: unknown, actor: string) {
    const value =
      raw === null || (raw as { model?: unknown })?.model === null
        ? null
        : parse(HarnessModel, (raw as { model?: unknown })?.model ?? raw);
    if (value) {
      const c = await this.get(value.provider);
      if (c.status !== 'open')
        throw new UnprocessableEntityException({
          code: 'invalid_llm_connection',
          message: 'LLM connection is closed',
          errors: [{ path: 'provider', message: 'closed' }],
        });
      if (c.models.length && !c.models.some((m) => m.id === value.id))
        throw new UnprocessableEntityException({
          code: 'invalid_llm_connection',
          message: 'model is not in the connection model list',
          errors: [{ path: 'id', message: 'not in models' }],
        });
    }
    await this.ds.transaction(async (m) => {
      if (value)
        await m
          .getRepository(SystemSetting)
          .save({ key: HARNESS_KEY, value, updatedBy: actor });
      else await m.getRepository(SystemSetting).delete({ key: HARNESS_KEY });
      await this.audit.record(m, {
        actor,
        action: 'llm.harness_model_set',
        subjectType: 'system_setting',
        subjectId: HARNESS_KEY,
        details: { model: value },
      });
    });
    return this.harnessModel();
  }

  /** AI SDK model for the cortex assistant; the key is fetched from vault per call and never stored. */
  async harnessLanguageModel(): Promise<{
    model: LanguageModel;
    ref: HarnessModelRef;
  }> {
    const { model: ref } = await this.harnessModel();
    const c = ref
      ? await this.repo.findOneBy({ id: ref.provider, status: 'open' })
      : null;
    if (!ref || !c)
      throw new ServiceUnavailableException({
        code: 'harness_model_not_configured',
        message: 'no LLM model is configured for the cortex assistant',
      });
    const key = c.secretRef
      ? ((await this.vault.get(llmSecretPath(c.id)))?.apiKey ?? undefined)
      : undefined;
    return { model: languageModelOf(c, ref.id, key), ref };
  }

  // -------------------------------------------------------------------------------------------
  // Embedding model settings (`embedding-model-settings`)
  // -------------------------------------------------------------------------------------------

  private async readEmbeddingSetting(
    m: EntityManager = this.ds.manager,
  ): Promise<StoredEmbeddingSetting> {
    const row = await m
      .getRepository(SystemSetting)
      .findOneBy({ key: EMBEDDING_KEY });
    if (!row || typeof row.value !== 'object' || row.value === null) {
      return { ...DEFAULT_EMBEDDING_SETTING };
    }
    const v = row.value as Partial<StoredEmbeddingSetting>;
    return {
      enabled: Boolean(v.enabled),
      mode: v.mode ?? 'preset',
      ...(v.preset ? { preset: v.preset } : {}),
      ...(v.baseUrl ? { baseUrl: v.baseUrl } : {}),
      ...(v.connectionId ? { connectionId: v.connectionId } : {}),
      ...(v.model ? { model: v.model } : {}),
      ...(typeof v.dimensions === 'number' ? { dimensions: v.dimensions } : {}),
      batchSize:
        typeof v.batchSize === 'number' &&
        Number.isFinite(v.batchSize) &&
        v.batchSize >= 1 &&
        v.batchSize <= 512
          ? Math.trunc(v.batchSize)
          : 64,
      secretRef: v.secretRef ?? null,
      generation:
        typeof v.generation === 'number' && v.generation >= 0
          ? v.generation
          : 0,
    };
  }

  private async notifyIfLinkedEmbeddingAffected(
    m: EntityManager,
    connectionId: string,
  ): Promise<void> {
    if (!this.outbox) return;
    const emb = await this.readEmbeddingSetting(m);
    if (
      emb.enabled &&
      emb.mode === 'connection' &&
      emb.connectionId === connectionId
    ) {
      const pv = this.policy ? await this.policy.current(m) : 0;
      await this.outbox.enqueue(m, {
        type: 'llm.embedding_model_changed',
        pv,
        enabled: false,
        generation: emb.generation,
      });
    }
  }

  /** Admin view of `llm.embedding_model`: exposes `hasKey`, never the API key value. */
  async getEmbeddingModel(): Promise<EmbeddingAdminView> {
    const cur = await this.readEmbeddingSetting();
    let hasKey = Boolean(cur.secretRef);
    let connectionClosed: boolean | undefined;
    let resolvedBaseUrl = cur.baseUrl;

    if (cur.mode === 'preset' && cur.preset) {
      resolvedBaseUrl =
        EMBEDDING_PRESET_MAP[cur.preset]?.baseUrl ?? cur.baseUrl;
    } else if (cur.mode === 'connection' && cur.connectionId) {
      const conn = await this.repo.findOneBy({ id: cur.connectionId });
      if (!conn || conn.status !== 'open') {
        connectionClosed = true;
        hasKey = false;
      } else {
        hasKey = Boolean(conn.secretRef);
        resolvedBaseUrl = conn.baseUrl;
      }
    }

    return {
      enabled: cur.enabled,
      mode: cur.mode,
      ...(cur.preset ? { preset: cur.preset } : {}),
      ...(resolvedBaseUrl ? { baseUrl: resolvedBaseUrl } : {}),
      ...(cur.connectionId ? { connectionId: cur.connectionId } : {}),
      ...(cur.model ? { model: cur.model } : {}),
      ...(cur.dimensions !== undefined ? { dimensions: cur.dimensions } : {}),
      batchSize: cur.batchSize,
      generation: cur.generation,
      hasKey,
      ...(connectionClosed ? { connectionClosed } : {}),
      presets: EMBEDDING_PRESETS,
    };
  }

  /** Runtime internal view (`GET /internal/v1/llm-connections/embedding`): flat config with `secretRef` only. */
  async getInternalEmbeddingConfig(): Promise<InternalEmbeddingConfig> {
    const cur = await this.readEmbeddingSetting();
    if (!cur.enabled || !cur.model) {
      return {
        enabled: false,
        generation: cur.generation,
        batchSize: cur.batchSize,
      };
    }

    if (cur.mode === 'connection') {
      if (!cur.connectionId) {
        return {
          enabled: false,
          generation: cur.generation,
          batchSize: cur.batchSize,
        };
      }
      const conn = await this.repo.findOneBy({ id: cur.connectionId });
      if (!conn || conn.status !== 'open') {
        return {
          enabled: false,
          generation: cur.generation,
          batchSize: cur.batchSize,
        };
      }
      return {
        enabled: true,
        baseUrl: conn.baseUrl,
        secretRef: conn.secretRef,
        model: cur.model,
        ...(cur.dimensions !== undefined ? { dimensions: cur.dimensions } : {}),
        batchSize: cur.batchSize,
        generation: cur.generation,
      };
    }

    const baseUrl =
      cur.mode === 'preset' && cur.preset
        ? EMBEDDING_PRESET_MAP[cur.preset]?.baseUrl
        : cur.baseUrl;
    if (!baseUrl) {
      return {
        enabled: false,
        generation: cur.generation,
        batchSize: cur.batchSize,
      };
    }
    return {
      enabled: true,
      baseUrl,
      secretRef: cur.secretRef ?? null,
      model: cur.model,
      ...(cur.dimensions !== undefined ? { dimensions: cur.dimensions } : {}),
      batchSize: cur.batchSize,
      generation: cur.generation,
    };
  }

  /** Updates `llm.embedding_model`, writes/deletes Vault key, bumps `generation` on vector-space change, audits, and emits outbox event. */
  async setEmbeddingModel(
    raw: unknown,
    actor: string,
  ): Promise<EmbeddingAdminView> {
    const parsed = EmbeddingUpdate.safeParse(raw);
    if (!parsed.success) {
      throw new UnprocessableEntityException({
        code: 'invalid_embedding_settings',
        message: 'invalid embedding model settings',
        errors: parsed.error.issues.map((i) => ({
          path: i.path.join('.'),
          message: i.message,
        })),
      });
    }
    const input = parsed.data;
    const prev = await this.readEmbeddingSetting();

    let resolvedBaseUrl: string | undefined;
    let resolvedDimensions = input.dimensions;
    let linkedConn: LlmConnection | null = null;

    if (input.mode === 'preset') {
      if (!input.preset) {
        throw new UnprocessableEntityException({
          code: 'invalid_embedding_settings',
          message: 'preset is required when mode is preset',
          errors: [{ path: 'preset', message: 'required' }],
        });
      }
      const spec = EMBEDDING_PRESET_MAP[input.preset];
      resolvedBaseUrl = spec.baseUrl;
      if (!resolvedDimensions && input.model) {
        resolvedDimensions = spec.models.find(
          (m) => m.id === input.model,
        )?.defaultDimensions;
      }
    } else if (input.mode === 'local') {
      resolvedBaseUrl = input.baseUrl?.replace(/\/+$/, '');
      if (input.enabled && !resolvedBaseUrl) {
        throw new UnprocessableEntityException({
          code: 'invalid_embedding_settings',
          message: 'baseUrl is required for local embedding server',
          errors: [{ path: 'baseUrl', message: 'required' }],
        });
      }
    } else if (input.mode === 'connection') {
      if (!input.connectionId) {
        throw new UnprocessableEntityException({
          code: 'invalid_embedding_settings',
          message: 'connectionId is required when mode is connection',
          errors: [{ path: 'connectionId', message: 'required' }],
        });
      }
      linkedConn = await this.repo.findOneBy({ id: input.connectionId });
      if (!linkedConn || linkedConn.status !== 'open') {
        throw new UnprocessableEntityException({
          code: 'invalid_embedding_settings',
          message: 'referenced LLM connection does not exist or is closed',
          errors: [{ path: 'connectionId', message: 'not open' }],
        });
      }
      resolvedBaseUrl = linkedConn.baseUrl;
    }

    if (input.enabled) {
      if (!input.model) {
        throw new UnprocessableEntityException({
          code: 'invalid_embedding_settings',
          message: 'model is required when embedding is enabled',
          errors: [{ path: 'model', message: 'required' }],
        });
      }
      if (
        !resolvedDimensions ||
        resolvedDimensions < 64 ||
        resolvedDimensions > 4000
      ) {
        throw new UnprocessableEntityException({
          code: 'invalid_embedding_settings',
          message:
            'dimensions (64..4000) is required when embedding is enabled',
          errors: [{ path: 'dimensions', message: 'required (64..4000)' }],
        });
      }
    }

    // Handle Vault secret updates (never written to Postgres)
    let nextSecretRef: string | null =
      input.mode === 'connection' ? null : (prev.secretRef ?? null);
    let keyChange: 'set' | 'removed' | null = null;
    if (input.mode !== 'connection' && input.apiKey !== undefined) {
      const cleaned = cleanKey(input.apiKey);
      if (cleaned) {
        this.requireVault();
        await this.vault.put(EMBEDDING_SECRET_PATH, { apiKey: cleaned });
        nextSecretRef = EMBEDDING_SECRET_REF;
        keyChange = 'set';
      } else {
        if (this.vault.configured) {
          await this.vault.remove(EMBEDDING_SECRET_PATH).catch(() => undefined);
        }
        nextSecretRef = null;
        keyChange = 'removed';
      }
    }

    if (
      input.enabled &&
      input.mode === 'preset' &&
      input.preset &&
      EMBEDDING_PRESET_MAP[input.preset].requiresKey &&
      !nextSecretRef
    ) {
      throw new UnprocessableEntityException({
        code: 'invalid_embedding_settings',
        message: 'apiKey is required for external embedding preset',
        errors: [{ path: 'apiKey', message: 'required' }],
      });
    }

    const prevBaseUrl =
      prev.mode === 'preset' && prev.preset
        ? EMBEDDING_PRESET_MAP[prev.preset]?.baseUrl
        : prev.mode === 'connection' && prev.connectionId
          ? ((await this.repo.findOneBy({ id: prev.connectionId }))?.baseUrl ??
            prev.baseUrl)
          : prev.baseUrl;

    const vectorSpaceChanged =
      input.enabled &&
      (prev.generation === 0 ||
        prev.model !== input.model ||
        prev.dimensions !== resolvedDimensions ||
        prevBaseUrl !== resolvedBaseUrl);
    const nextGeneration = vectorSpaceChanged
      ? prev.generation + 1
      : prev.generation;

    const next: StoredEmbeddingSetting = {
      enabled: input.enabled,
      mode: input.mode,
      ...(input.mode === 'preset' && input.preset
        ? { preset: input.preset }
        : {}),
      ...(input.mode === 'local' && resolvedBaseUrl
        ? { baseUrl: resolvedBaseUrl }
        : input.mode === 'preset' && resolvedBaseUrl
          ? { baseUrl: resolvedBaseUrl }
          : {}),
      ...(input.mode === 'connection' && input.connectionId
        ? { connectionId: input.connectionId }
        : {}),
      ...(input.model ? { model: input.model } : {}),
      ...(resolvedDimensions !== undefined
        ? { dimensions: resolvedDimensions }
        : {}),
      batchSize: input.batchSize,
      secretRef: nextSecretRef,
      generation: nextGeneration,
    };

    await this.ds.transaction(async (m) => {
      await m.getRepository(SystemSetting).save({
        key: EMBEDDING_KEY,
        value: next as unknown as Record<string, unknown>,
        updatedBy: actor,
      });
      await this.audit.record(m, {
        actor,
        action: 'llm.embedding_model_set',
        subjectType: 'system_setting',
        subjectId: EMBEDDING_KEY,
        details: {
          before: {
            enabled: prev.enabled,
            mode: prev.mode,
            model: prev.model ?? null,
            dimensions: prev.dimensions ?? null,
            generation: prev.generation,
          },
          after: {
            enabled: next.enabled,
            mode: next.mode,
            preset: next.preset ?? null,
            connectionId: next.connectionId ?? null,
            model: next.model ?? null,
            dimensions: next.dimensions ?? null,
            batchSize: next.batchSize,
            generation: next.generation,
            hasKey: Boolean(nextSecretRef || linkedConn?.secretRef),
            keyChange,
          },
        },
      });
      if (this.outbox) {
        const pv = this.policy ? await this.policy.current(m) : 0;
        await this.outbox.enqueue(m, {
          type: 'llm.embedding_model_changed',
          pv,
          enabled: next.enabled,
          ...(next.enabled && next.model ? { model: next.model } : {}),
          ...(next.enabled && next.dimensions !== undefined
            ? { dimensions: next.dimensions }
            : {}),
          generation: next.generation,
        });
      }
    });

    return this.getEmbeddingModel();
  }

  /**
   * Probes an OpenAI-compatible embeddings endpoint (`POST {baseUrl}/embeddings`),
   * auto-detecting `dimensions` (64..4000) without ever returning secrets or raw provider errors.
   */
  async probeEmbedding(raw: unknown): Promise<EmbeddingProbeResult> {
    const parsed = EmbeddingProbe.safeParse(raw);
    if (!parsed.success) {
      throw new UnprocessableEntityException({
        code: 'invalid_embedding_settings',
        message: 'invalid embedding probe parameters',
        errors: parsed.error.issues.map((i) => ({
          path: i.path.join('.'),
          message: i.message,
        })),
      });
    }
    const input = parsed.data;
    let baseUrl: string | undefined;
    let key = cleanKey(input.apiKey);

    if (input.mode === 'preset') {
      if (!input.preset) {
        return { ok: false, latencyMs: 0, error: 'missing_preset' };
      }
      baseUrl = EMBEDDING_PRESET_MAP[input.preset].baseUrl;
      if (!key) {
        const cur = await this.readEmbeddingSetting();
        if (cur.secretRef && this.vault.configured) {
          key = (await this.vault.get(EMBEDDING_SECRET_PATH))?.apiKey;
        }
      }
    } else if (input.mode === 'local') {
      baseUrl = input.baseUrl?.replace(/\/+$/, '');
      if (!key) {
        const cur = await this.readEmbeddingSetting();
        if (cur.secretRef && this.vault.configured) {
          key = (await this.vault.get(EMBEDDING_SECRET_PATH))?.apiKey;
        }
      }
    } else if (input.mode === 'connection') {
      if (!input.connectionId) {
        return { ok: false, latencyMs: 0, error: 'missing_connection' };
      }
      const conn = await this.repo.findOneBy({ id: input.connectionId });
      if (!conn || conn.status !== 'open') {
        return { ok: false, latencyMs: 0, error: 'connection_closed' };
      }
      baseUrl = conn.baseUrl.replace(/\/+$/, '');
      if (!key && conn.secretRef) {
        this.requireVault();
        key = (await this.vault.get(llmSecretPath(conn.id)))?.apiKey;
      }
    }

    if (!baseUrl) {
      return { ok: false, latencyMs: 0, error: 'missing_base_url' };
    }

    const headers: Record<string, string> = {
      'content-type': 'application/json',
      ...(key ? { authorization: `Bearer ${key}` } : {}),
    };
    const payload: Record<string, unknown> = {
      model: input.model,
      input: 'megabrain probe',
      ...(input.dimensions !== undefined
        ? { dimensions: input.dimensions }
        : {}),
    };

    const started = Date.now();
    let res: Response;
    try {
      res = await fetch(`${baseUrl}/embeddings`, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        redirect: 'manual',
        signal: AbortSignal.timeout(10_000),
      });
    } catch (e) {
      const latencyMs = Date.now() - started;
      const name = e instanceof Error ? e.name : 'Error';
      return {
        ok: false,
        latencyMs,
        error: name === 'TimeoutError' ? 'timeout' : 'unreachable',
      };
    }

    const latencyMs = Date.now() - started;
    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel().catch(() => undefined);
      return { ok: false, latencyMs, error: `http_${res.status}` };
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      return {
        ok: false,
        latencyMs,
        error:
          res.status === 401 || res.status === 403
            ? 'unauthorized'
            : `http_${res.status}`,
      };
    }

    const rawBytes = new Uint8Array(await res.arrayBuffer());
    if (rawBytes.byteLength > MAX_EMBEDDING_PROBE_BYTES) {
      return { ok: false, latencyMs, error: 'invalid_response' };
    }
    let body: { data?: Array<{ embedding?: unknown }> } | null = null;
    try {
      body = JSON.parse(Buffer.from(rawBytes).toString('utf8')) as {
        data?: Array<{ embedding?: unknown }>;
      };
    } catch {
      return { ok: false, latencyMs, error: 'invalid_response' };
    }

    const vec = body?.data?.[0]?.embedding;
    if (
      !Array.isArray(vec) ||
      vec.length === 0 ||
      !vec.every((n) => typeof n === 'number' && Number.isFinite(n))
    ) {
      return { ok: false, latencyMs, error: 'invalid_response' };
    }
    if (vec.length < 64 || vec.length > 4000) {
      return { ok: false, latencyMs, error: 'unsupported_dimensions' };
    }

    return { ok: true, dimensions: vec.length, latencyMs };
  }

  // -------------------------------------------------------------------------------------------
  // Reranker model settings (`reranker-model-settings`, Stage 5)
  // -------------------------------------------------------------------------------------------

  private async readRerankerSetting(
    m: EntityManager = this.ds.manager,
  ): Promise<StoredRerankerSetting> {
    const row = await m
      .getRepository(SystemSetting)
      .findOneBy({ key: RERANKER_KEY });
    if (!row || typeof row.value !== 'object' || row.value === null) {
      return { ...DEFAULT_RERANKER_SETTING };
    }
    const v = row.value as Partial<StoredRerankerSetting>;
    return {
      enabled: Boolean(v.enabled),
      mode: v.mode ?? 'preset',
      ...(v.preset ? { preset: v.preset } : {}),
      ...(v.baseUrl ? { baseUrl: v.baseUrl } : {}),
      ...(v.connectionId ? { connectionId: v.connectionId } : {}),
      ...(v.model ? { model: v.model } : {}),
      topN:
        typeof v.topN === 'number' && Number.isFinite(v.topN) && v.topN >= 1
          ? Math.min(50, Math.trunc(v.topN))
          : 25,
      secretRef: v.secretRef ?? null,
    };
  }

  private async notifyIfLinkedRerankerAffected(
    m: EntityManager,
    connectionId: string,
  ): Promise<void> {
    if (!this.outbox) return;
    const rr = await this.readRerankerSetting(m);
    if (
      rr.enabled &&
      rr.mode === 'connection' &&
      rr.connectionId === connectionId
    ) {
      const pv = this.policy ? await this.policy.current(m) : 0;
      await this.outbox.enqueue(m, {
        type: 'llm.reranker_model_changed',
        pv,
        enabled: false,
      });
    }
  }

  /** Admin view of `llm.reranker_model`: exposes `hasKey`, never the API key value. */
  async getRerankerModel(): Promise<RerankerAdminView> {
    const cur = await this.readRerankerSetting();
    let hasKey = Boolean(cur.secretRef);
    let connectionClosed: boolean | undefined;
    let resolvedBaseUrl = cur.baseUrl;

    if (cur.mode === 'preset' && cur.preset) {
      resolvedBaseUrl = RERANKER_PRESET_MAP[cur.preset]?.baseUrl ?? cur.baseUrl;
    } else if (cur.mode === 'connection' && cur.connectionId) {
      const conn = await this.repo.findOneBy({ id: cur.connectionId });
      if (!conn || conn.status !== 'open') {
        connectionClosed = true;
        hasKey = false;
      } else {
        hasKey = Boolean(conn.secretRef);
        resolvedBaseUrl = conn.baseUrl;
      }
    }

    return {
      enabled: cur.enabled,
      mode: cur.mode,
      ...(cur.preset ? { preset: cur.preset } : {}),
      ...(resolvedBaseUrl ? { baseUrl: resolvedBaseUrl } : {}),
      ...(cur.connectionId ? { connectionId: cur.connectionId } : {}),
      ...(cur.model ? { model: cur.model } : {}),
      topN: cur.topN,
      hasKey,
      ...(connectionClosed ? { connectionClosed } : {}),
      presets: RERANKER_PRESETS,
    };
  }

  /** Runtime internal view (`GET /internal/v1/llm-connections/reranker`): `secretRef` only, no secret value. */
  async getInternalRerankerConfig(): Promise<InternalRerankerConfig> {
    const cur = await this.readRerankerSetting();
    if (!cur.enabled || !cur.model) {
      return { enabled: false, topN: cur.topN };
    }
    if (cur.mode === 'connection') {
      if (!cur.connectionId) return { enabled: false, topN: cur.topN };
      const conn = await this.repo.findOneBy({ id: cur.connectionId });
      if (!conn || conn.status !== 'open') {
        return { enabled: false, topN: cur.topN };
      }
      return {
        enabled: true,
        baseUrl: conn.baseUrl,
        secretRef: conn.secretRef,
        model: cur.model,
        topN: cur.topN,
      };
    }

    const baseUrl =
      cur.mode === 'preset' && cur.preset
        ? RERANKER_PRESET_MAP[cur.preset]?.baseUrl
        : cur.baseUrl;
    if (!baseUrl) return { enabled: false, topN: cur.topN };
    return {
      enabled: true,
      baseUrl,
      secretRef: cur.secretRef ?? null,
      model: cur.model,
      topN: cur.topN,
    };
  }

  /** Updates `llm.reranker_model`, stores key only in Vault, audits, and emits `llm.reranker_model_changed` (NO reindex). */
  async setRerankerModel(
    raw: unknown,
    actor: string,
  ): Promise<RerankerAdminView> {
    const parsed = RerankerUpdate.safeParse(raw);
    if (!parsed.success) {
      throw new UnprocessableEntityException({
        code: 'invalid_reranker_settings',
        message: 'invalid reranker model settings',
        errors: parsed.error.issues.map((i) => ({
          path: i.path.join('.'),
          message: i.message,
        })),
      });
    }
    const input = parsed.data;
    const prev = await this.readRerankerSetting();

    let resolvedBaseUrl: string | undefined;
    let linkedConn: LlmConnection | null = null;

    if (input.mode === 'preset') {
      if (!input.preset) {
        throw new UnprocessableEntityException({
          code: 'invalid_reranker_settings',
          message: 'preset is required when mode is preset',
          errors: [{ path: 'preset', message: 'required' }],
        });
      }
      resolvedBaseUrl = RERANKER_PRESET_MAP[input.preset].baseUrl;
    } else if (input.mode === 'local') {
      resolvedBaseUrl = input.baseUrl?.replace(/\/+$/, '');
      if (input.enabled && !resolvedBaseUrl) {
        throw new UnprocessableEntityException({
          code: 'invalid_reranker_settings',
          message: 'baseUrl is required for local reranker server',
          errors: [{ path: 'baseUrl', message: 'required' }],
        });
      }
    } else if (input.mode === 'connection') {
      if (!input.connectionId) {
        throw new UnprocessableEntityException({
          code: 'invalid_reranker_settings',
          message: 'connectionId is required when mode is connection',
          errors: [{ path: 'connectionId', message: 'required' }],
        });
      }
      linkedConn = await this.repo.findOneBy({ id: input.connectionId });
      if (!linkedConn || linkedConn.status !== 'open') {
        throw new UnprocessableEntityException({
          code: 'invalid_reranker_settings',
          message: 'referenced LLM connection does not exist or is closed',
          errors: [{ path: 'connectionId', message: 'not open' }],
        });
      }
      resolvedBaseUrl = linkedConn.baseUrl;
    }

    if (input.enabled && !input.model) {
      throw new UnprocessableEntityException({
        code: 'invalid_reranker_settings',
        message: 'model is required when reranker is enabled',
        errors: [{ path: 'model', message: 'required' }],
      });
    }

    let nextSecretRef: string | null =
      input.mode === 'connection' ? null : (prev.secretRef ?? null);
    let keyChange: 'set' | 'removed' | null = null;
    if (input.mode !== 'connection' && input.apiKey !== undefined) {
      const cleaned = cleanKey(input.apiKey);
      if (cleaned) {
        this.requireVault();
        await this.vault.put(RERANKER_SECRET_PATH, { apiKey: cleaned });
        nextSecretRef = RERANKER_SECRET_REF;
        keyChange = 'set';
      } else {
        if (this.vault.configured) {
          await this.vault.remove(RERANKER_SECRET_PATH).catch(() => undefined);
        }
        nextSecretRef = null;
        keyChange = 'removed';
      }
    }

    if (
      input.enabled &&
      input.mode === 'preset' &&
      input.preset &&
      RERANKER_PRESET_MAP[input.preset].requiresKey &&
      !nextSecretRef
    ) {
      throw new UnprocessableEntityException({
        code: 'invalid_reranker_settings',
        message: 'apiKey is required for external reranker preset',
        errors: [{ path: 'apiKey', message: 'required' }],
      });
    }

    const next: StoredRerankerSetting = {
      enabled: input.enabled,
      mode: input.mode,
      ...(input.mode === 'preset' && input.preset
        ? { preset: input.preset }
        : {}),
      ...(resolvedBaseUrl && input.mode !== 'connection'
        ? { baseUrl: resolvedBaseUrl }
        : {}),
      ...(input.mode === 'connection' && input.connectionId
        ? { connectionId: input.connectionId }
        : {}),
      ...(input.model ? { model: input.model } : {}),
      topN: input.topN,
      secretRef: nextSecretRef,
    };

    await this.ds.transaction(async (m) => {
      await m.getRepository(SystemSetting).save({
        key: RERANKER_KEY,
        value: next as unknown as Record<string, unknown>,
        updatedBy: actor,
      });
      await this.audit.record(m, {
        actor,
        action: 'llm.reranker_model_set',
        subjectType: 'system_setting',
        subjectId: RERANKER_KEY,
        details: {
          before: {
            enabled: prev.enabled,
            mode: prev.mode,
            model: prev.model ?? null,
            topN: prev.topN,
          },
          after: {
            enabled: next.enabled,
            mode: next.mode,
            preset: next.preset ?? null,
            connectionId: next.connectionId ?? null,
            model: next.model ?? null,
            topN: next.topN,
            hasKey: Boolean(nextSecretRef || linkedConn?.secretRef),
            keyChange,
          },
        },
      });
      if (this.outbox) {
        const pv = this.policy ? await this.policy.current(m) : 0;
        await this.outbox.enqueue(m, {
          type: 'llm.reranker_model_changed',
          pv,
          enabled: next.enabled,
          ...(next.enabled && next.model ? { model: next.model } : {}),
        });
      }
    });

    return this.getRerankerModel();
  }

  /**
   * Probes a reranker endpoint (`POST {baseUrl}/rerank`) with 10s timeout & `redirect: 'manual'`,
   * supporting Cohere/Jina/vLLM (`results`), Voyage (`data`), and TEI (array) responses.
   */
  async probeReranker(raw: unknown): Promise<RerankerProbeResult> {
    const parsed = RerankerProbe.safeParse(raw);
    if (!parsed.success) {
      throw new UnprocessableEntityException({
        code: 'invalid_reranker_settings',
        message: 'invalid reranker probe parameters',
        errors: parsed.error.issues.map((i) => ({
          path: i.path.join('.'),
          message: i.message,
        })),
      });
    }
    const input = parsed.data;
    let baseUrl: string | undefined;
    let key = cleanKey(input.apiKey);

    if (input.mode === 'preset') {
      if (!input.preset) {
        return { ok: false, latencyMs: 0, error: 'missing_preset' };
      }
      baseUrl = RERANKER_PRESET_MAP[input.preset].baseUrl;
      if (!key) {
        const cur = await this.readRerankerSetting();
        if (cur.secretRef && this.vault.configured) {
          key = (await this.vault.get(RERANKER_SECRET_PATH))?.apiKey;
        }
      }
    } else if (input.mode === 'local') {
      baseUrl = input.baseUrl?.replace(/\/+$/, '');
      if (!key) {
        const cur = await this.readRerankerSetting();
        if (cur.secretRef && this.vault.configured) {
          key = (await this.vault.get(RERANKER_SECRET_PATH))?.apiKey;
        }
      }
    } else if (input.mode === 'connection') {
      if (!input.connectionId) {
        return { ok: false, latencyMs: 0, error: 'missing_connection' };
      }
      const conn = await this.repo.findOneBy({ id: input.connectionId });
      if (!conn || conn.status !== 'open') {
        return { ok: false, latencyMs: 0, error: 'connection_closed' };
      }
      baseUrl = conn.baseUrl.replace(/\/+$/, '');
      if (!key && conn.secretRef) {
        this.requireVault();
        key = (await this.vault.get(llmSecretPath(conn.id)))?.apiKey;
      }
    }

    if (!baseUrl) {
      return { ok: false, latencyMs: 0, error: 'missing_base_url' };
    }

    const url = /\/rerank$/i.test(baseUrl) ? baseUrl : `${baseUrl}/rerank`;
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      ...(key ? { authorization: `Bearer ${key}` } : {}),
    };
    const started = Date.now();
    let res: Response;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: input.model,
          query: 'megabrain probe',
          documents: ['megabrain document alpha', 'megabrain document beta'],
          top_n: 2,
        }),
        redirect: 'manual',
        signal: AbortSignal.timeout(10_000),
      });
    } catch (e) {
      const latencyMs = Date.now() - started;
      const name = e instanceof Error ? e.name : 'Error';
      return {
        ok: false,
        latencyMs,
        error: name === 'TimeoutError' ? 'timeout' : 'unreachable',
      };
    }

    const latencyMs = Date.now() - started;
    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel().catch(() => undefined);
      return { ok: false, latencyMs, error: `http_${res.status}` };
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      return {
        ok: false,
        latencyMs,
        error:
          res.status === 401 || res.status === 403
            ? 'unauthorized'
            : `http_${res.status}`,
      };
    }

    const rawBytes = new Uint8Array(await res.arrayBuffer());
    if (rawBytes.byteLength > MAX_EMBEDDING_PROBE_BYTES) {
      return { ok: false, latencyMs, error: 'invalid_response' };
    }
    let body: unknown;
    try {
      body = JSON.parse(Buffer.from(rawBytes).toString('utf8'));
    } catch {
      return { ok: false, latencyMs, error: 'invalid_response' };
    }

    const items = Array.isArray(body)
      ? body
      : body && typeof body === 'object'
        ? Array.isArray((body as { results?: unknown }).results)
          ? ((body as { results: unknown[] }).results ?? [])
          : Array.isArray((body as { data?: unknown }).data)
            ? ((body as { data: unknown[] }).data ?? [])
            : null
        : null;

    if (!items || items.length === 0) {
      return { ok: false, latencyMs, error: 'invalid_response' };
    }
    const valid = items.some((it) => {
      if (!it || typeof it !== 'object') return false;
      const rec = it as {
        index?: unknown;
        relevance_score?: unknown;
        score?: unknown;
      };
      const score =
        typeof rec.relevance_score === 'number'
          ? rec.relevance_score
          : rec.score;
      return (
        typeof rec.index === 'number' &&
        typeof score === 'number' &&
        Number.isFinite(score)
      );
    });
    if (!valid) {
      return { ok: false, latencyMs, error: 'invalid_response' };
    }
    return { ok: true, resultsCount: items.length, latencyMs };
  }
}
