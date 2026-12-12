import {
  ConflictException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';
import { z } from 'zod';
import {
  HarnessEngines,
  LlmProviderKind,
  type LlmConnectionInfo,
} from '@megabrain/contracts/cortex';
import { AuditService } from '@modules/audit/audit.service';
import { VaultKv } from '@modules/mailbox/vault-kv';
import type { LanguageModel } from 'ai';
import { LlmConnection, type LlmModel } from './llm-connection.entity';
import { languageModelOf } from './llm-client';
import { SystemSetting } from './system-setting.entity';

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

/** LLM connections in system settings: keys live in vault, runtime receives references only. */
@Injectable()
export class LlmService {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly vault: VaultKv,
    private readonly audit: AuditService,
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
}
