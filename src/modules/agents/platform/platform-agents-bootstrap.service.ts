import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';
import { parseAgentSpec } from '@megabrain/contracts';
import { PAGE_BUILDER_AGENT_ID } from '@megabrain/contracts/cortex';
import { AllConfigType } from '@config/config.type';
import { AuditRecord } from '@modules/audit/audit-record.entity';
import { AuditService } from '@modules/audit/audit.service';
import { LlmConnection } from '@modules/llm/llm-connection.entity';
import { LlmService } from '@modules/llm/llm.service';
import { BuiltinTool, toolKey } from '@modules/tools/builtin-tool.entity';
import { ToolsService } from '@modules/tools/tools.service';
import { Agent, AgentVersion } from '../agent.entity';
import {
  agentBlobRefs,
  BLOB_STORE,
  BlobStoreDisabledError,
  DisabledBlobStore,
  type BlobStore,
} from '../builder/blob-store';
import {
  computePlatformBundleSha256,
  loadPageBuilderBundle,
  type PageBuilderBundle,
} from './page-builder/manifest';

export interface PlatformBootstrapResult {
  action: 'created' | 'updated' | 'unchanged';
  agentId: string;
  version: number;
  sha256: string;
  status: 'active' | 'stopped';
  blobsWritten: boolean;
}

const FALLBACK_MODEL = { provider: 'deepseek', id: 'deepseek-flash' } as const;

interface AvailableModel {
  provider: string;
  id: string;
  label?: string;
  isDefault: boolean;
}

/** Keep the connection's actual routing key, including when Flash is served by a gateway. */
function pageBuilderModel(models: AvailableModel[]) {
  const selected =
    models.find(
      (m) => m.provider === 'deepseek' && m.id === 'deepseek-flash',
    ) ??
    models.find((m) => m.id === 'deepseek-flash') ??
    models.find((m) =>
      [m.id, m.label].some((name) =>
        /(?:^|[/:])deepseek[- ]v?4[.]1[- ]flash(?:-1017)?$/i.test(name ?? ''),
      ),
    ) ??
    models.find((m) => m.isDefault) ??
    models[0] ??
    FALLBACK_MODEL;
  return { provider: selected.provider, id: selected.id };
}

/**
 * Idempotent bootstrap of platform-supplied system agents (`page-builder`).
 * Runs on application bootstrap and from installation/tenant seeds under a transactional advisory lock.
 */
@Injectable()
export class PlatformAgentsBootstrapService implements OnApplicationBootstrap {
  private readonly logger = new Logger(PlatformAgentsBootstrapService.name);

  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly config: ConfigService<AllConfigType>,
    @Optional() @Inject(BLOB_STORE) private readonly blobs?: BlobStore,
    @Optional() private readonly tools?: ToolsService,
    @Optional() private readonly llm?: LlmService,
    @Optional() private readonly audit?: AuditService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.bootstrap();
  }

  /**
   * Idempotently creates v1 or releases v(N+1) of `page-builder` when the bundle or the selected model changes.
   * Preserves existing `status` (including `stopped` from emergency shutdown) across platform releases.
   */
  async bootstrap(
    tenantOverride?: string,
    opts?: { bundle?: PageBuilderBundle },
  ): Promise<PlatformBootstrapResult> {
    const tenant =
      tenantOverride ??
      this.config.get('cortex', { infer: true })?.tenant ??
      process.env.CORTEX_TENANT ??
      'acme';
    const bundle = opts?.bundle ?? loadPageBuilderBundle();
    const sha256 = computePlatformBundleSha256(bundle);
    const store: BlobStore = this.blobs ?? new DisabledBlobStore();

    return this.ds.transaction(async (m) => {
      await m.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
        `platform_agent:${bundle.id}`,
      ]);

      const agents = m.getRepository(Agent);
      const existing = await agents.findOneBy({ id: bundle.id });
      const model = await this.resolveModel(m);

      if (
        existing &&
        existing.platformSpecSha256 === sha256 &&
        existing.currentVersion !== null
      ) {
        const published = await m.getRepository(AgentVersion).findOneBy({
          agent: { id: bundle.id },
          version: existing.currentVersion,
        });
        const previous = published && JSON.parse(published.spec).model;
        if (
          previous?.provider === model.provider &&
          previous?.id === model.id
        ) {
          return {
            action: 'unchanged' as const,
            agentId: bundle.id,
            version: existing.currentVersion,
            sha256,
            status: existing.status,
            blobsWritten: false,
          };
        }
      }

      const requiredRefs = bundle.tools.map((t) =>
        t.ref.replace(/^registry:/, ''),
      );
      await this.assertToolsReady(m, requiredRefs);

      const [{ max }] = (await m.query(
        `SELECT COALESCE(MAX(v.version), 0) AS max FROM agent_version v WHERE v."agentId" = $1`,
        [bundle.id],
      )) as { max: number }[];
      const version = Number(max) + 1;

      const refs = agentBlobRefs(tenant, bundle.id, version);
      const rawSpec = {
        id: bundle.id,
        version,
        owner: { tenant, createdBy: 'platform' },
        model,
        instructions: refs.instructions,
        skills: bundle.skills.map((s) => ({
          name: s.name,
          description: s.description,
          ref: refs.skill(s.name),
        })),
        tools: bundle.tools.map((t) => ({
          ref: t.ref,
          approval: t.approval,
        })),
        subagents: [],
        capabilities: {
          canCreateWatch: bundle.capabilities.canCreateWatch,
          canRunAgents: [...bundle.capabilities.canRunAgents],
        },
        limits: { ...bundle.limits },
      };

      const parsed = parseAgentSpec(rawSpec);
      if (!parsed.ok) {
        throw new Error(
          `platform agent ${bundle.id} spec failed validation: ${JSON.stringify(parsed.errors)}`,
        );
      }

      let blobsWritten = false;
      try {
        await store.putText(refs.instructions, bundle.instructions);
        for (const s of bundle.skills) {
          await store.putText(refs.skill(s.name), s.text);
        }
        blobsWritten = true;
      } catch (e) {
        if (e instanceof BlobStoreDisabledError) {
          this.logger.warn(
            `Object storage is not configured; continuing bootstrap of ${bundle.id}@${version} without S3 upload`,
          );
        } else {
          throw e;
        }
      }

      const actor = `platform:${bundle.release}`;
      const previousVersion = existing?.currentVersion ?? null;
      const status: 'active' | 'stopped' = existing?.status ?? 'active';

      if (!existing) {
        await agents.insert({
          id: PAGE_BUILDER_AGENT_ID,
          title: bundle.title,
          description: bundle.description,
          owner: null,
          origin: 'platform',
          kind: 'system',
          status: 'active',
          source: 'platform',
          starters: [],
          currentVersion: version,
          platformSpecSha256: sha256,
        });
      } else {
        // Never overwrite `status`: an admin emergency shutdown (`stopped`) MUST survive platform releases.
        await agents.update(
          { id: bundle.id },
          {
            title: bundle.title,
            description: bundle.description,
            origin: 'platform',
            kind: 'system',
            source: 'platform',
            currentVersion: version,
            platformSpecSha256: sha256,
          },
        );
      }

      await m.getRepository(AgentVersion).insert({
        agent: { id: bundle.id },
        version,
        spec: JSON.stringify(parsed.spec),
        uploadedBy: actor,
      });

      const details = {
        version,
        previousVersion,
        release: bundle.release,
        sha256,
        status,
        blobsWritten,
      };
      if (this.audit) {
        await this.audit.record(m, {
          actor,
          action: 'agent.platform_released',
          subjectType: 'agent',
          subjectId: bundle.id,
          details,
        });
      } else {
        await m.insert(AuditRecord, {
          actor,
          action: 'agent.platform_released',
          subjectType: 'agent',
          subjectId: bundle.id,
          reason: null,
          details: details as never,
        });
      }

      return {
        action: existing ? ('updated' as const) : ('created' as const),
        agentId: bundle.id,
        version,
        sha256,
        status,
        blobsWritten,
      };
    });
  }

  private async assertToolsReady(
    m: EntityManager,
    refs: readonly string[],
  ): Promise<void> {
    if (this.tools) {
      const checks = await this.tools.check(refs, m);
      const bad = checks.filter((c) => c.status !== 'ok');
      if (bad.length > 0) {
        throw new Error(
          `platform agent tools not ready in builtin_tool: ${bad.map((b) => `${b.ref}(${b.status})`).join(', ')}`,
        );
      }
      return;
    }
    const all = await m.getRepository(BuiltinTool).find();
    const byKey = new Map(all.map((t) => [toolKey(t), t]));
    const bad = refs.filter((ref) => {
      const t = byKey.get(ref);
      return !t || !t.riskClass;
    });
    if (bad.length > 0) {
      throw new Error(
        `platform agent tools not ready in builtin_tool: ${bad.join(', ')}`,
      );
    }
  }

  private async resolveModel(
    m: EntityManager,
  ): Promise<{ provider: string; id: string }> {
    try {
      if (this.llm) {
        return pageBuilderModel(await this.llm.models());
      }
      const open = await m.getRepository(LlmConnection).find({
        where: { status: 'open' },
        order: { isDefault: 'DESC', title: 'ASC' },
      });
      return pageBuilderModel(
        open.flatMap((c) =>
          c.models.map((item) => ({
            ...item,
            provider: c.id,
            isDefault: c.isDefault && c.defaultModel === item.id,
          })),
        ),
      );
    } catch (e) {
      this.logger.warn(
        `Failed to resolve default LLM model during bootstrap, falling back to ${FALLBACK_MODEL.provider}/${FALLBACK_MODEL.id}: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
    return { ...FALLBACK_MODEL };
  }
}
