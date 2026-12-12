import { ForbiddenException } from '@nestjs/common';
import {
  PAGE_BUILDER_AGENT_ID,
  PAGE_SYSTEM_TOOL_KEYS,
} from '@megabrain/contracts/cortex';
import { AuditRecord } from '@modules/audit/audit-record.entity';
import { BuiltinTool } from '@modules/tools/builtin-tool.entity';
import { PLATFORM_PAGE_TOOLS } from '@modules/tools/platform-tools';
import { Agent, AgentVersion } from '../agent.entity';
import { AgentsService } from '../agents.service';
import { DisabledBlobStore, MemoryBlobStore } from '../builder/blob-store';
import {
  assertMutableAgent,
  assertNotReservedAgentId,
  isSystemAgent,
} from './guards';
import {
  computePlatformBundleSha256,
  loadPageBuilderBundle,
} from './page-builder/manifest';
import { PlatformAgentsBootstrapService } from './platform-agents-bootstrap.service';

describe('page-builder bundle, guards & PlatformAgentsBootstrapService', () => {
  describe('bundle manifest & 7 skills integrity', () => {
    it('содержит ровно 7 системных page.*@1 инструментов (без space.read/space.save_artifact) и 7 чистых навыков MIT', () => {
      const bundle = loadPageBuilderBundle();
      expect(bundle.id).toBe(PAGE_BUILDER_AGENT_ID);
      expect(bundle.title).toBe('Конструктор страниц');
      expect(bundle.tools.map((t) => t.ref)).toEqual(
        PAGE_SYSTEM_TOOL_KEYS.map((k) => `registry:${k}`),
      );
      expect(bundle.tools.every((t) => t.approval === 'never')).toBe(true);
      expect(bundle.tools.some((t) => t.ref.includes('space.'))).toBe(false);
      expect(bundle.tools.some((t) => t.ref.includes('page.create'))).toBe(
        false,
      );
      expect(bundle.capabilities).toEqual({
        canCreateWatch: false,
        canRunAgents: [],
      });
      expect(bundle.limits).toEqual({
        maxSteps: 80,
        maxTokens: 8_000_000,
        timeout: '15m',
      });
      expect(bundle.skills.map((s) => s.name)).toEqual([
        'page-report',
        'page-presentation',
        'page-analytics',
        'page-diagrams',
        'page-timeline',
        'page-comparison',
        'page-spec',
      ]);

      const forbiddenPatterns = [
        /html-skills-listen/i,
        /CLAUDE_PLUGIN_ROOT/,
        /submitToClaude/,
        /__CLAUDE_SUBMIT_URL__/,
        /Publish to Claude\.ai/i,
        /AskUserQuestion/,
        /localStorage/,
        /sessionStorage/,
        /fonts\.googleapis\.com/i,
        /megabrain\.submit/i,
      ];
      const allTexts = [
        bundle.instructions,
        ...bundle.skills.map((s) => s.text),
      ];
      for (const text of allTexts) {
        expect(text.trim().length).toBeGreaterThan(200);
        for (const re of forbiddenPatterns) {
          expect(text).not.toMatch(re);
        }
      }
      for (const s of bundle.skills) {
        expect(s.description.length).toBeGreaterThan(10);
        expect(s.description.length).toBeLessThanOrEqual(1000);
      }
    });
  });

  describe('immutability guards', () => {
    it('блокирует мутации системного агента и зарезервированного ID с 403 system_agent_immutable', () => {
      const sys = {
        id: PAGE_BUILDER_AGENT_ID,
        kind: 'system' as const,
        origin: 'platform' as const,
      };
      const custom = {
        id: 'sales-report',
        kind: 'custom' as const,
        origin: 'tenant' as const,
      };
      expect(isSystemAgent(sys)).toBe(true);
      expect(isSystemAgent(custom)).toBe(false);
      expect(() => assertMutableAgent(custom)).not.toThrow();
      expect(() => assertMutableAgent(sys)).toThrow(ForbiddenException);
      try {
        assertMutableAgent(sys);
      } catch (e: any) {
        expect(e.getResponse()).toMatchObject({
          code: 'system_agent_immutable',
        });
      }
      expect(() => assertNotReservedAgentId('sales-report')).not.toThrow();
      expect(() => assertNotReservedAgentId(PAGE_BUILDER_AGENT_ID)).toThrow(
        ForbiddenException,
      );
    });
  });

  describe('PlatformAgentsBootstrapService', () => {
    function makeBootstrapEnv(blobStore: MemoryBlobStore | DisabledBlobStore) {
      let agentRow: Agent | null = null;
      const versions: { version: number; spec: string; uploadedBy: string }[] =
        [];
      const audits: any[] = [];
      const locks: string[] = [];

      const manager: any = {
        query: (sql: string, params?: any[]) => {
          if (sql.includes('pg_advisory_xact_lock')) {
            locks.push(String(params?.[0]));
            return Promise.resolve([]);
          }
          if (sql.includes('COALESCE(MAX(v.version), 0)')) {
            const max = versions.reduce((a, b) => Math.max(a, b.version), 0);
            return Promise.resolve([{ max }]);
          }
          return Promise.resolve([]);
        },
        getRepository: (entity: unknown) => {
          if (entity === Agent) {
            return {
              findOneBy: ({ id }: { id: string }) =>
                Promise.resolve(
                  agentRow && agentRow.id === id ? { ...agentRow } : null,
                ),
              insert: (data: Partial<Agent>) => {
                agentRow = { ...data } as Agent;
                return Promise.resolve();
              },
              update: (_where: { id: string }, patch: Partial<Agent>) => {
                if (agentRow) agentRow = { ...agentRow, ...patch };
                return Promise.resolve();
              },
            };
          }
          if (entity === AgentVersion) {
            return {
              findOneBy: ({ version }: { version: number }) =>
                Promise.resolve(versions.find((v) => v.version === version)),
              insert: (row: any) => {
                versions.push({
                  version: row.version,
                  spec: row.spec,
                  uploadedBy: row.uploadedBy,
                });
                return Promise.resolve();
              },
            };
          }
          if (entity === BuiltinTool) {
            return {
              find: () => Promise.resolve(PLATFORM_PAGE_TOOLS),
            };
          }
          if (entity === AuditRecord) {
            return {
              insert: (row: any) => {
                audits.push(row);
                return Promise.resolve();
              },
            };
          }
          throw new Error(`unexpected repository: ${String(entity)}`);
        },
        insert: (_entity: unknown, row: any) => {
          audits.push(row);
          return Promise.resolve();
        },
      };

      const ds: any = {
        manager,
        transaction: async <T>(fn: (m: any) => Promise<T>) => {
          // Clone state so rollback on thrown error behaves like a real transaction.
          const snapAgent = agentRow ? { ...agentRow } : null;
          const snapVersionsLen = versions.length;
          const snapAuditsLen = audits.length;
          try {
            return await fn(manager);
          } catch (e) {
            agentRow = snapAgent;
            versions.length = snapVersionsLen;
            audits.length = snapAuditsLen;
            throw e;
          }
        },
      };

      const config: any = {
        get: () => ({ tenant: 'acme' }),
      };
      const tools: any = {
        check: (refs: string[]) =>
          Promise.resolve(
            refs.map((ref) => ({
              ref,
              status: 'ok' as const,
              riskClass: 'read' as const,
              queue: ref === 'page.review@1' ? 'llm' : 'sandbox',
              systemOnly: true,
              autoAttach: 'none' as const,
              managedByPlatform: true,
            })),
          ),
      };
      const llm: any = {
        models: jest
          .fn()
          .mockResolvedValue([
            { provider: 'deepseek', id: 'deepseek-chat', isDefault: true },
          ]),
      };
      const audit: any = {
        record: (_m: any, entry: any) => {
          audits.push(entry);
          return Promise.resolve();
        },
      };

      const svc = new PlatformAgentsBootstrapService(
        ds,
        config,
        blobStore,
        tools,
        llm,
        audit,
      );
      return {
        svc,
        llm,
        getAgent: () => agentRow,
        setAgentStatus: (status: 'active' | 'stopped') => {
          if (agentRow) agentRow.status = status;
        },
        versions,
        audits,
        locks,
      };
    }

    it('переключает только page-builder на установленную DeepSeek V4.1 Flash при том же пакете', async () => {
      const env = makeBootstrapEnv(new MemoryBlobStore());
      await env.svc.bootstrap('acme');
      env.llm.models.mockResolvedValue([
        { provider: 'armada', id: 'qwen', isDefault: true },
        { provider: 'installed', id: 'deepseek-flash', isDefault: false },
      ]);
      const result = await env.svc.bootstrap('acme');
      expect(result).toMatchObject({ action: 'updated', version: 2 });
      expect(JSON.parse(env.versions[1].spec).model).toEqual({
        provider: 'installed',
        id: 'deepseek-flash',
      });
      expect((await env.svc.bootstrap('acme')).action).toBe('unchanged');
      expect(env.versions).toHaveLength(2);
    });

    it('с MemoryBlobStore: создаёт v1, идемпотентен при повторе, выпускает v2 при смене хэша и сохраняет status=stopped', async () => {
      const blobs = new MemoryBlobStore();
      const env = makeBootstrapEnv(blobs);

      const first = await env.svc.bootstrap('acme');
      expect(first).toMatchObject({
        action: 'created',
        agentId: PAGE_BUILDER_AGENT_ID,
        version: 1,
        status: 'active',
        blobsWritten: true,
      });
      expect(env.locks).toContain('platform_agent:page-builder');
      expect(env.getAgent()).toMatchObject({
        id: PAGE_BUILDER_AGENT_ID,
        origin: 'platform',
        kind: 'system',
        source: 'platform',
        owner: null,
        status: 'active',
        currentVersion: 1,
      });
      // Instructions + 7 skills stored under version 1 prefix.
      expect(
        blobs.objects.has('agents/acme/page-builder/1/instructions.md'),
      ).toBe(true);
      expect(
        blobs.objects.has('agents/acme/page-builder/1/skills/page-report.md'),
      ).toBe(true);
      expect(blobs.objects.size).toBe(8);
      expect(env.versions).toHaveLength(1);
      expect(env.audits).toHaveLength(1);
      expect(env.audits[0].action).toBe('agent.platform_released');

      // Re-run with identical bundle: no-op.
      const again = await env.svc.bootstrap('acme');
      expect(again).toMatchObject({
        action: 'unchanged',
        version: 1,
        blobsWritten: false,
      });
      expect(env.versions).toHaveLength(1);
      expect(env.audits).toHaveLength(1);

      // Simulate emergency shutdown, then release a new platform bundle version.
      env.setAgentStatus('stopped');
      const v2Bundle = {
        ...loadPageBuilderBundle(),
        release: '1.2.0',
        instructions: loadPageBuilderBundle().instructions + '\n<!-- v2 -->',
      };
      const updated = await env.svc.bootstrap('acme', { bundle: v2Bundle });
      expect(updated).toMatchObject({
        action: 'updated',
        version: 2,
        status: 'stopped',
        sha256: computePlatformBundleSha256(v2Bundle),
        blobsWritten: true,
      });
      expect(env.getAgent()?.status).toBe('stopped');
      expect(env.getAgent()?.currentVersion).toBe(2);
      expect(env.versions).toHaveLength(2);
      // v1 blobs preserved alongside v2 blobs.
      expect(
        blobs.objects.has('agents/acme/page-builder/1/instructions.md'),
      ).toBe(true);
      expect(
        blobs.objects.has('agents/acme/page-builder/2/instructions.md'),
      ).toBe(true);
      expect(env.audits).toHaveLength(2);
      expect(env.audits[1].details).toMatchObject({
        version: 2,
        previousVersion: 1,
        status: 'stopped',
      });
    });

    it('откатывает транзакцию при ошибке записи в настроенный BlobStore', async () => {
      const blobs = new MemoryBlobStore();
      blobs.failNextPut = true;
      const env = makeBootstrapEnv(blobs);

      await expect(env.svc.bootstrap('acme')).rejects.toThrow(
        'storage unavailable',
      );
      expect(env.getAgent()).toBeNull();
      expect(env.versions).toHaveLength(0);
    });

    it('с DisabledBlobStore: не падает и создаёт запись агента без записи в S3', async () => {
      const env = makeBootstrapEnv(new DisabledBlobStore());
      const res = await env.svc.bootstrap('acme');
      expect(res).toMatchObject({
        action: 'created',
        version: 1,
        blobsWritten: false,
      });
      expect(env.getAgent()?.currentVersion).toBe(1);
      expect(env.versions).toHaveLength(1);
    });
  });

  describe('AgentsService.validate: отклонение systemOnly-инструментов у пользовательского агента', () => {
    it('возвращает нарушение для systemOnly инструмента вместе с другими ошибками спеки', async () => {
      const m: any = {
        query: () => Promise.resolve([]),
        getRepository: () => ({
          findOne: () => Promise.resolve({ id: 7, status: { id: 1 } }),
        }),
      };
      const tools: any = {
        check: () =>
          Promise.resolve([
            {
              ref: 'page.write_files@1',
              status: 'ok',
              riskClass: 'read',
              queue: 'sandbox',
              systemOnly: true,
              autoAttach: 'none',
              managedByPlatform: true,
            },
            { ref: 'doc.missing@9', status: 'unknown' },
          ]),
      };
      const svc = new AgentsService(
        { manager: m } as any,
        {} as any,
        { permissionsOfUser: () => Promise.resolve([]) } as any,
        tools,
        { check: () => Promise.resolve([]) } as any,
        {} as any,
        {} as any,
        { getOrThrow: () => ({ tenant: 'acme' }) } as any,
      );

      const res = await svc.validate(
        {
          id: 'custom-agent',
          version: 1,
          owner: { tenant: 'acme', createdBy: 'user:7' },
          model: { provider: 'deepseek', id: 'deepseek-chat' },
          instructions: 'blob://custom.md',
          tools: [
            { ref: 'registry:page.write_files@1' },
            { ref: 'registry:doc.missing@9' },
          ],
          limits: { maxSteps: 10, maxTokens: 10_000, timeout: '5m' },
        },
        7,
        m,
      );
      expect(res.errors).toEqual(
        expect.arrayContaining([
          {
            path: 'tools',
            tool: 'registry:page.write_files@1',
            message:
              'tool is system-only and can only be assigned to system agents',
          },
          {
            path: 'tools',
            tool: 'registry:doc.missing@9',
            message: 'tool is not in the registry',
          },
        ]),
      );
    });
  });
});
