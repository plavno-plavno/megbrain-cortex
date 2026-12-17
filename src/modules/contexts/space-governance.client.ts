import {
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  InternalContextSourcesResponse,
  InternalContextSourceSummary,
  NamedContextDetail,
  NamedContextSummary,
  type ContextLevel,
  type ContextSensitivity,
  type IndexStatus,
  type InternalCreateOrgContextRequest,
  type InternalCurateContextRequest,
  type InternalCurateSourceRequest,
  type InternalPromoteContextRequest,
} from '@megabrain/contracts';
import { AllConfigType } from '@config/config.type';

/**
 * Strictly metadata-only HTTP client to megabrain-core Space `/v1/internal/contexts/*` and
 * `/v1/internal/context-sources/*` (`space-context-stage-5`, Task 3.1).
 *
 * Two-contour privacy invariant: Cortex NEVER receives or persists document text, chunks,
 * snippets, or embeddings — every response is parsed through strict metadata-only Zod schemas.
 */
@Injectable()
export class SpaceGovernanceClient {
  constructor(private readonly config: ConfigService<AllConfigType>) {}

  private endpoint(): { url: string; token?: string; tenant: string } {
    const cortex = this.config.getOrThrow('cortex', { infer: true });
    if (!cortex.space?.url) {
      throw new ServiceUnavailableException({
        code: 'space_unavailable',
        message: 'Space service URL is not configured in Cortex',
      });
    }
    return {
      url: cortex.space.url.replace(/\/+$/, ''),
      token: cortex.space.token ?? undefined,
      tenant: cortex.tenant,
    };
  }

  private async request<T>(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<T> {
    const ep = this.endpoint();
    let res: Response;
    try {
      res = await fetch(`${ep.url}${path}`, {
        method,
        headers: {
          ...(ep.token ? { authorization: `Bearer ${ep.token}` } : {}),
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(10_000),
      });
    } catch (e) {
      throw new ServiceUnavailableException({
        code: 'space_unavailable',
        message: `Space governance request failed: ${e instanceof Error ? e.message : String(e)}`,
      });
    }

    if (res.status === 404) {
      throw new NotFoundException({ code: 'not_found', message: 'not found' });
    }
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new ServiceUnavailableException({
        code: 'space_error',
        message: `Space governance HTTP ${res.status}: ${text.slice(0, 200)}`,
      });
    }
    return (await res.json()) as T;
  }

  async ensureOrgSpace(
    scopeId: string,
    kind: 'department' | 'company',
  ): Promise<void> {
    const ep = this.endpoint();
    try {
      await fetch(`${ep.url}/v1/spaces`, {
        method: 'POST',
        headers: {
          ...(ep.token ? { authorization: `Bearer ${ep.token}` } : {}),
          'content-type': 'application/json',
        },
        body: JSON.stringify({ tenant: ep.tenant, spaceId: scopeId, kind }),
        signal: AbortSignal.timeout(5_000),
      });
    } catch {
      // Best-effort space provisioning; context metadata creation still succeeds.
    }
  }

  async listContexts(filter?: {
    level?: ContextLevel;
    scopeId?: string;
    verified?: boolean;
    includeArchived?: boolean;
    expiringBefore?: string;
  }): Promise<NamedContextSummary[]> {
    const ep = this.endpoint();
    const qs = new URLSearchParams();
    if (filter?.level) qs.set('level', filter.level);
    if (filter?.scopeId) qs.set('scopeId', filter.scopeId);
    if (filter?.verified !== undefined)
      qs.set('verified', String(filter.verified));
    if (filter?.includeArchived) qs.set('includeArchived', 'true');
    if (filter?.expiringBefore) qs.set('expiringBefore', filter.expiringBefore);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    const json = await this.request<{ contexts?: unknown[] }>(
      'GET',
      `/v1/internal/contexts/${encodeURIComponent(ep.tenant)}${suffix}`,
    );
    return (json.contexts ?? []).map((item) => NamedContextSummary.parse(item));
  }

  async getContext(contextId: string): Promise<NamedContextDetail> {
    const ep = this.endpoint();
    const json = await this.request<{ context: unknown }>(
      'GET',
      `/v1/internal/contexts/${encodeURIComponent(ep.tenant)}/${encodeURIComponent(contextId)}`,
    );
    return NamedContextDetail.parse(json.context);
  }

  async createOrgContext(
    input: InternalCreateOrgContextRequest,
  ): Promise<NamedContextDetail> {
    const ep = this.endpoint();
    const scopeId =
      input.level === 'company'
        ? `company:${ep.tenant}`
        : `dept:${input.departmentId}`;
    await this.ensureOrgSpace(scopeId, input.level);
    const json = await this.request<{ context: unknown }>(
      'POST',
      `/v1/internal/contexts/${encodeURIComponent(ep.tenant)}`,
      input,
    );
    return NamedContextDetail.parse(json.context);
  }

  async curateContext(
    contextId: string,
    patch: InternalCurateContextRequest,
  ): Promise<NamedContextSummary> {
    const ep = this.endpoint();
    const json = await this.request<{ context: unknown }>(
      'PATCH',
      `/v1/internal/contexts/${encodeURIComponent(ep.tenant)}/${encodeURIComponent(contextId)}`,
      patch,
    );
    return NamedContextSummary.parse(json.context);
  }

  async promoteToOrgContext(
    contextId: string,
    input: InternalPromoteContextRequest,
  ): Promise<NamedContextDetail> {
    const ep = this.endpoint();
    const json = await this.request<{ context: unknown }>(
      'POST',
      `/v1/internal/contexts/${encodeURIComponent(ep.tenant)}/${encodeURIComponent(contextId)}/promote`,
      input,
    );
    return NamedContextDetail.parse(json.context);
  }

  async revokeShare(
    contextId: string,
    shareId: string,
  ): Promise<{ contextId: string; shareId: string; revoked: true }> {
    const ep = this.endpoint();
    return this.request<{ contextId: string; shareId: string; revoked: true }>(
      'DELETE',
      `/v1/internal/contexts/${encodeURIComponent(ep.tenant)}/${encodeURIComponent(contextId)}/shares/${encodeURIComponent(shareId)}`,
    );
  }

  async listSources(filter?: {
    scope?: string;
    verified?: boolean;
    sensitivity?: ContextSensitivity;
    expiringBefore?: string;
    status?: IndexStatus | 'deleted';
    limit?: number;
  }): Promise<InternalContextSourceSummary[]> {
    const ep = this.endpoint();
    const qs = new URLSearchParams();
    if (filter?.scope) qs.set('scope', filter.scope);
    if (filter?.verified !== undefined)
      qs.set('verified', String(filter.verified));
    if (filter?.sensitivity) qs.set('sensitivity', filter.sensitivity);
    if (filter?.expiringBefore) qs.set('expiringBefore', filter.expiringBefore);
    if (filter?.status) qs.set('status', filter.status);
    if (filter?.limit !== undefined) qs.set('limit', String(filter.limit));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    const json = await this.request<unknown>(
      'GET',
      `/v1/internal/context-sources/${encodeURIComponent(ep.tenant)}${suffix}`,
    );
    return InternalContextSourcesResponse.parse(json).sources;
  }

  async curateSource(
    input: InternalCurateSourceRequest,
  ): Promise<InternalContextSourceSummary> {
    const ep = this.endpoint();
    const json = await this.request<{ source: unknown }>(
      'PATCH',
      `/v1/internal/context-sources/${encodeURIComponent(ep.tenant)}`,
      input,
    );
    return InternalContextSourceSummary.parse(json.source);
  }
}
