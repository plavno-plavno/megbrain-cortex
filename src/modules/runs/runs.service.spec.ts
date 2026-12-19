import {
  CONTEXT_LIST_TOOL_KEY,
  CONTEXT_QUERY_TOOL_KEY,
  CONTEXT_READ_TOOL_KEY,
  CONTEXT_SAVE_TOOL_KEY,
  CONTEXT_SEARCH_TOOL_KEY,
  CONTEXT_SHARE_TOOL_KEY,
  PAGE_BUILDER_AGENT_ID,
  PAGE_CREATE_TOOL_KEY,
  PAGE_SYSTEM_TOOL_KEYS,
  type CapabilityTokenClaims,
} from '@megabrain/contracts/cortex';
import {
  DOC_CREATE_TOOL_KEY,
  DOC_EDIT_TOOL_KEY,
  DOC_READ_TOOL_KEY,
  PLATFORM_DOC_TOOL_KEYS,
} from '@modules/tools/platform-tools';
import { Agent, AgentVersion } from '@modules/agents/agent.entity';
import { SpaceAgent } from '@modules/spaces/entities/space-agent.entity';
import { SpaceConnection } from '@modules/spaces/entities/space-connection.entity';
import { SpaceMember } from '@modules/spaces/entities/space-member.entity';
import { Space } from '@modules/spaces/entities/space.entity';
import { StatusEnum } from '@modules/statuses/statuses.enum';
import { User } from '@usersModule/entities/user.entity';
import { RunGrant, RunPermissionSet, TenantPolicy } from './run.entity';
import {
  autoAttachApproval,
  isForbiddenPageBuilderTool,
  isValidDataSourcePath,
  resolveClientFacing,
  RunsService,
} from './runs.service';

describe('RunsService.compute (личная и Space авторизация)', () => {
  const sampleSpec = {
    id: 'agent-1',
    version: 1,
    owner: { tenant: 'acme', createdBy: 'user:1' },
    model: { provider: 'deepseek', id: 'deepseek-chat' },
    instructions: 'blob://specs/agent-1.md',
    tools: [
      { ref: 'registry:fs.read@1' },
      { ref: 'registry:device.ping@1' },
      { ref: 'registry:web.fetch@1' },
      { ref: 'mcp:erp', allow: ['create_order', 'delete_all'] },
      { ref: 'mcp:crm', allow: ['search'] },
      { ref: 'mcp:billing', allow: ['invoice.read'] },
    ],
    limits: { maxSteps: 20, maxTokens: 10000, timeout: '5m' },
  };

  const defaultAutoAttach = [
    {
      ref: DOC_CREATE_TOOL_KEY,
      riskClass: 'read' as const,
      queue: 'docs' as const,
      managedByPlatform: true,
    },
    {
      ref: DOC_EDIT_TOOL_KEY,
      riskClass: 'read' as const,
      queue: 'docs' as const,
      managedByPlatform: true,
    },
    {
      ref: DOC_READ_TOOL_KEY,
      riskClass: 'read' as const,
      queue: 'docs' as const,
      managedByPlatform: true,
    },
    {
      ref: PAGE_CREATE_TOOL_KEY,
      riskClass: 'read' as const,
      queue: 'system' as const,
      managedByPlatform: true,
    },
  ];

  function makeService(
    spaceConns: { connectionId: string; allowedTools: string[] | null }[],
    opts?: {
      spec?: Record<string, unknown>;
      deniedTools?: string[];
      autoAttach?: {
        ref: string;
        riskClass: 'read' | 'write' | 'external' | 'irreversible';
        queue: string;
        managedByPlatform: boolean;
      }[];
    },
  ) {
    const activeSpec = opts?.spec ?? sampleSpec;
    const m: any = {
      query: () => Promise.resolve([]),
      getRepository: (entity: unknown) => {
        if (entity === AgentVersion) {
          return {
            findOneBy: () =>
              Promise.resolve({ spec: JSON.stringify(activeSpec) }),
          };
        }
        if (entity === TenantPolicy) {
          return {
            findOneBy: () =>
              Promise.resolve({
                id: 1,
                deniedTools: opts?.deniedTools ?? [],
                maxSteps: null,
                maxTokens: null,
                maxRunSeconds: null,
              }),
          };
        }
        if (entity === SpaceConnection) {
          return {
            findBy: () => Promise.resolve(spaceConns),
          };
        }
        throw new Error(`unexpected repository: ${String(entity)}`);
      },
    };

    const authz: any = {
      permissionsOfUser: () => Promise.resolve(['*']),
    };
    const tools: any = {
      listAutoAttach: () =>
        Promise.resolve(opts?.autoAttach ?? defaultAutoAttach),
      availableWithQueueTo: (_granted: string[], refs: string[]) => {
        const all = [
          {
            ref: 'fs.read@1',
            riskClass: 'local' as const,
            queue: 'device' as const,
          },
          {
            ref: 'device.ping@1',
            riskClass: 'local' as const,
            queue: 'device' as const,
          },
          {
            ref: 'web.fetch@1',
            riskClass: 'external' as const,
            queue: 'web-fetch' as const,
          },
        ];
        return Promise.resolve(all.filter((t) => refs.includes(t.ref)));
      },
    };
    const connections: any = {
      availableTo: (_granted: string[], refs: string[]) => {
        const all = [
          { ref: 'mcp:erp/create_order', riskClass: 'write' as const },
          { ref: 'mcp:erp/delete_all', riskClass: 'destructive' as const },
          { ref: 'mcp:crm/search', riskClass: 'read' as const },
          { ref: 'mcp:billing/invoice.read', riskClass: 'read' as const },
        ];
        return Promise.resolve(all.filter((t) => refs.includes(t.ref)));
      },
    };

    const svc = new RunsService(
      { manager: m } as any,
      authz,
      tools,
      connections,
      {} as any,
      {} as any,
      {} as any,
    );

    return { svc, m };
  }

  it('без spaceId сохраняет fs.*, device и все разрешённые MCP подключения', async () => {
    const { svc, m } = makeService([]);
    const grant = await svc.compute(m, {
      userId: 1,
      agentId: 'agent-1',
      version: 1,
    });

    expect(grant.tools.map((t) => t.key)).toEqual([
      'device.ping@1',
      'fs.read@1',
      'mcp:billing/invoice.read',
      'mcp:crm/search',
      'mcp:erp/create_order',
      'mcp:erp/delete_all',
      'web.fetch@1',
    ]);
    expect(grant.dropped).toEqual([]);
  });

  it('со spaceId вырезает fs.*/device, оставляет серверные инструменты и фильтрует MCP по SpaceConnection.allowedTools', async () => {
    const { svc, m } = makeService([
      { connectionId: 'erp', allowedTools: ['create_order'] },
      { connectionId: 'billing', allowedTools: null },
    ]);
    const grant = await svc.compute(m, {
      userId: 1,
      agentId: 'agent-1',
      version: 1,
      spaceId: 'spc_test',
    });

    expect(grant.tools.map((t) => t.key)).toEqual([
      'mcp:billing/invoice.read',
      'mcp:erp/create_order',
      'web.fetch@1',
    ]);
    expect(grant.dropped).toEqual([
      'fs.read@1',
      'device.ping@1',
      'mcp:erp/delete_all',
      'mcp:crm/search',
    ]);
  });

  it('поддерживает полный формат mcp:<conn>/<tool> в allowedTools', async () => {
    const { svc, m } = makeService([
      { connectionId: 'erp', allowedTools: ['mcp:erp/delete_all'] },
    ]);
    const grant = await svc.compute(m, {
      userId: 1,
      agentId: 'agent-1',
      version: 1,
      spaceId: 'spc_test',
    });

    expect(grant.tools.map((t) => t.key)).toEqual([
      'mcp:erp/delete_all',
      'web.fetch@1',
    ]);
  });

  describe('admitSpace (допуск агента и встроенного оркестратора harness)', () => {
    function makeAdmitMgr(opts: {
      role?: 'owner' | 'editor' | 'viewer' | null;
      attached?: boolean;
    }) {
      const m: any = {
        getRepository: (entity: unknown) => {
          if (entity === Space) {
            return {
              findOneBy: () =>
                Promise.resolve({ id: 'spc_test', status: 'active' }),
            };
          }
          if (entity === SpaceMember) {
            return {
              findOneBy: () =>
                Promise.resolve(
                  opts.role
                    ? { spaceId: 'spc_test', subjectId: 2, role: opts.role }
                    : null,
                ),
            };
          }
          if (entity === SpaceAgent) {
            return {
              findOneBy: () =>
                Promise.resolve(
                  opts.attached
                    ? { spaceId: 'spc_test', agentId: 'sales-report' }
                    : null,
                ),
            };
          }
          throw new Error(`unexpected repository: ${String(entity)}`);
        },
      };
      const svc = new RunsService(
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
      );
      return { svc: svc as any, m };
    }

    it('допускает встроенного оркестратора harness для редактора без записи в SpaceAgent', async () => {
      const { svc, m } = makeAdmitMgr({ role: 'editor', attached: false });
      await expect(svc.admitSpace(m, 2, 'harness', 'spc_test')).resolves.toBe(
        'editor',
      );
    });

    it('отклоняет viewer даже для harness и неприкреплённых обычных агентов для editor', async () => {
      const { svc: viewerSvc, m: viewerM } = makeAdmitMgr({
        role: 'viewer',
        attached: false,
      });
      await expect(
        viewerSvc.admitSpace(viewerM, 2, 'harness', 'spc_test'),
      ).rejects.toMatchObject({
        response: { code: 'forbidden' },
      });

      const { svc: editorSvc, m: editorM } = makeAdmitMgr({
        role: 'editor',
        attached: false,
      });
      await expect(
        editorSvc.admitSpace(editorM, 2, 'sales-report', 'spc_test'),
      ).rejects.toMatchObject({
        response: {
          code: 'forbidden',
          message: 'agent is not attached to space',
        },
      });
    });
  });

  describe('generic-page-agent: clientFacing, автоподключение page.create@1 и делегирование page-builder', () => {
    it('resolveClientFacing: явный флаг, fallback harness/spaceId, fail-closed для обычных и всегда false для системного', () => {
      const custom = { kind: 'custom' as const, origin: 'tenant' as const };
      const system = { kind: 'system' as const, origin: 'platform' as const };
      expect(
        resolveClientFacing(
          { agentId: 'sales-report', clientFacing: true },
          custom,
        ),
      ).toBe(true);
      expect(
        resolveClientFacing(
          { agentId: 'harness', clientFacing: false },
          custom,
        ),
      ).toBe(false);
      expect(
        resolveClientFacing(
          { agentId: 'sales-report', spaceId: 'spc_1', clientFacing: false },
          custom,
        ),
      ).toBe(false);
      expect(resolveClientFacing({ agentId: 'harness' }, custom)).toBe(true);
      expect(
        resolveClientFacing(
          { agentId: 'sales-report', spaceId: 'spc_1' },
          custom,
        ),
      ).toBe(true);
      expect(resolveClientFacing({ agentId: 'sales-report' }, custom)).toBe(
        false,
      );
      expect(
        resolveClientFacing(
          { agentId: PAGE_BUILDER_AGENT_ID, clientFacing: true },
          system,
        ),
      ).toBe(false);
      expect(
        resolveClientFacing(
          { agentId: PAGE_BUILDER_AGENT_ID, spaceId: 'spc_1' },
          system,
        ),
      ).toBe(false);
    });

    it('isValidDataSourcePath принимает inbox/|docs/|artifacts/ и отклоняет .., /, .derived/ и управляющие символы', () => {
      expect(isValidDataSourcePath('inbox/report.csv')).toBe(true);
      expect(isValidDataSourcePath('docs/q3/sales.json')).toBe(true);
      expect(
        isValidDataSourcePath('artifacts/page-builder/run-1/old.html'),
      ).toBe(true);

      expect(isValidDataSourcePath('/docs/a.csv')).toBe(false);
      expect(isValidDataSourcePath('docs/../secret.txt')).toBe(false);
      expect(isValidDataSourcePath('docs/./a.csv')).toBe(false);
      expect(isValidDataSourcePath('.derived/index.json')).toBe(false);
      expect(isValidDataSourcePath('other/file.csv')).toBe(false);
      expect(isValidDataSourcePath('docs/bad\nname.csv')).toBe(false);
      expect(isValidDataSourcePath('docs/bad\x00.csv')).toBe(false);
    });

    it('isForbiddenPageBuilderTool блокирует page.create@1, doc.*/docs, space.*, fs.*, device, mcp:* и web.fetch*', () => {
      expect(isForbiddenPageBuilderTool(PAGE_CREATE_TOOL_KEY, 'system')).toBe(
        true,
      );
      expect(isForbiddenPageBuilderTool(DOC_CREATE_TOOL_KEY, 'docs')).toBe(
        true,
      );
      expect(isForbiddenPageBuilderTool(DOC_READ_TOOL_KEY, 'docs')).toBe(true);
      expect(isForbiddenPageBuilderTool(DOC_EDIT_TOOL_KEY, 'docs')).toBe(true);
      expect(isForbiddenPageBuilderTool('doc.parse@2', 'docs')).toBe(true);
      expect(isForbiddenPageBuilderTool('custom.docx@1', 'docs')).toBe(true);
      expect(isForbiddenPageBuilderTool('space.read@1', 'space')).toBe(true);
      expect(isForbiddenPageBuilderTool('context.search@1', 'space')).toBe(
        true,
      );
      expect(isForbiddenPageBuilderTool('context.read@1', 'space')).toBe(true);
      expect(isForbiddenPageBuilderTool('context.list@1', 'space')).toBe(true);
      expect(isForbiddenPageBuilderTool('space.save_artifact@1', 'space')).toBe(
        true,
      );
      expect(isForbiddenPageBuilderTool('fs.read@1', 'device')).toBe(true);
      expect(isForbiddenPageBuilderTool('custom.dev@1', 'device')).toBe(true);
      expect(isForbiddenPageBuilderTool('mcp:erp/stock.get', 'mcp')).toBe(true);
      expect(isForbiddenPageBuilderTool('web.fetch@1', 'web-fetch')).toBe(true);
      expect(isForbiddenPageBuilderTool('page.write_files@1', 'sandbox')).toBe(
        false,
      );
      expect(isForbiddenPageBuilderTool('page.review@1', 'llm')).toBe(false);
    });

    it('compute автоподключает page.create@1 и doc.*@1 для clientFacing=true; при остановке page-builder снимает только page.create@1, сохраняя doc.*@1', async () => {
      const { svc, m } = makeService([]);
      const granted = await svc.compute(m, {
        userId: 1,
        agentId: 'agent-1',
        version: 1,
        clientFacing: true,
        pageBuilderActive: true,
      });
      for (const key of [PAGE_CREATE_TOOL_KEY, ...PLATFORM_DOC_TOOL_KEYS]) {
        expect(granted.tools).toContainEqual({
          key,
          approval: 'never',
          risk: 'read',
        });
      }
      expect(granted.canRunAgents).toEqual([PAGE_BUILDER_AGENT_ID]);

      // Headless / watch (clientFacing=false) does NOT receive page.create@1 or doc.*@1.
      const headless = await svc.compute(m, {
        userId: 1,
        agentId: 'agent-1',
        version: 1,
        clientFacing: false,
        pageBuilderActive: true,
      });
      for (const key of [PAGE_CREATE_TOOL_KEY, ...PLATFORM_DOC_TOOL_KEYS]) {
        expect(headless.tools.some((t) => t.key === key)).toBe(false);
      }
      expect(headless.canRunAgents).toBeUndefined();

      // Stopped page-builder removes page.create@1 and can_run_agents, while doc.*@1 remain active.
      const stopped = await svc.compute(m, {
        userId: 1,
        agentId: 'agent-1',
        version: 1,
        clientFacing: true,
        pageBuilderActive: false,
      });
      expect(stopped.tools.some((t) => t.key === PAGE_CREATE_TOOL_KEY)).toBe(
        false,
      );
      expect(stopped.canRunAgents).toBeUndefined();
      for (const key of PLATFORM_DOC_TOOL_KEYS) {
        expect(stopped.tools).toContainEqual({
          key,
          approval: 'never',
          risk: 'read',
        });
      }
    });

    it('compute учитывает deniedTools политики и исключает дубликаты при явном упоминании doc.*@1 в спеке', async () => {
      const specWithDoc = {
        ...sampleSpec,
        tools: [
          ...sampleSpec.tools,
          { ref: `registry:${DOC_CREATE_TOOL_KEY}` },
          { ref: `registry:${DOC_EDIT_TOOL_KEY}` },
        ],
      };
      const { svc, m } = makeService([], {
        spec: specWithDoc,
        deniedTools: [DOC_EDIT_TOOL_KEY],
      });

      const granted = await svc.compute(m, {
        userId: 1,
        agentId: 'agent-1',
        version: 1,
        clientFacing: true,
        pageBuilderActive: false,
      });
      // doc.create@1 appears exactly once despite being listed in spec.tools.
      expect(
        granted.tools.filter((t) => t.key === DOC_CREATE_TOOL_KEY),
      ).toEqual([
        { key: DOC_CREATE_TOOL_KEY, approval: 'never', risk: 'read' },
      ]);
      expect(granted.tools).toContainEqual({
        key: DOC_READ_TOOL_KEY,
        approval: 'never',
        risk: 'read',
      });
      // Denied doc.edit@1 is excluded from tools and reported in dropped (was in spec).
      expect(granted.tools.some((t) => t.key === DOC_EDIT_TOOL_KEY)).toBe(
        false,
      );
      expect(granted.dropped).toEqual([DOC_EDIT_TOOL_KEY]);
      expect(granted.canRunAgents).toBeUndefined();

      // On headless run, spec-referenced autoAttach tools are dropped and not granted.
      const headless = await svc.compute(m, {
        userId: 1,
        agentId: 'agent-1',
        version: 1,
        clientFacing: false,
        pageBuilderActive: true,
      });
      expect(headless.tools.some((t) => t.key === DOC_CREATE_TOOL_KEY)).toBe(
        false,
      );
      expect(headless.dropped).toEqual([
        DOC_CREATE_TOOL_KEY,
        DOC_EDIT_TOOL_KEY,
      ]);
    });

    it('полный цикл authorize / renew / upgrade для клиентских запусков и делегированного page-builder (в т.ч. в Space и при остановке)', async () => {
      const agents = new Map<string, Agent>([
        [
          'harness',
          {
            id: 'harness',
            origin: 'tenant',
            kind: 'custom',
            status: 'active',
            currentVersion: 1,
          } as Agent,
        ],
        [
          'sales-report',
          {
            id: 'sales-report',
            origin: 'tenant',
            kind: 'custom',
            status: 'active',
            currentVersion: 1,
          } as Agent,
        ],
        [
          PAGE_BUILDER_AGENT_ID,
          {
            id: PAGE_BUILDER_AGENT_ID,
            origin: 'platform',
            kind: 'system',
            status: 'active',
            currentVersion: 1,
          } as Agent,
        ],
      ]);

      const pageBuilderSpec = {
        id: PAGE_BUILDER_AGENT_ID,
        version: 1,
        owner: { tenant: 'acme', createdBy: 'platform' },
        model: { provider: 'deepseek', id: 'deepseek-chat' },
        instructions: 'blob://agents/acme/page-builder/1/instructions.md',
        tools: [
          ...PAGE_SYSTEM_TOOL_KEYS.map((k) => ({
            ref: `registry:${k}`,
            approval: 'never',
          })),
          // Even if a corrupted spec contained forbidden tools, defense-in-depth MUST strip them:
          { ref: 'registry:page.create@1' },
          { ref: 'registry:doc.create@1' },
          { ref: 'registry:doc.read@1' },
          { ref: 'registry:doc.edit@1' },
          { ref: 'registry:space.save_artifact@1' },
          { ref: 'registry:fs.read@1' },
          { ref: 'registry:web.fetch@1' },
          { ref: 'mcp:erp', allow: ['stock.get'] },
        ],
        capabilities: { canCreateWatch: false, canRunAgents: [] },
        limits: { maxSteps: 80, maxTokens: 8_000_000, timeout: '15m' },
      };
      const parentSpec = {
        id: 'sales-report',
        version: 1,
        owner: { tenant: 'acme', createdBy: 'user:1' },
        model: { provider: 'deepseek', id: 'deepseek-chat' },
        instructions: 'blob://sales.md',
        tools: [
          { ref: 'registry:fs.read@1' },
          { ref: 'registry:web.fetch@1' },
          { ref: 'mcp:erp', allow: ['stock.get'] },
        ],
        limits: { maxSteps: 50, maxTokens: 1_000_000, timeout: '1h' },
      };

      const runs = new Map<string, RunGrant>();
      const permSets = new Map<
        string,
        { id: number; runId: string; hash: string; tools: any[] }[]
      >();
      let permSeq = 1;
      const issuedTokens = new Map<string, CapabilityTokenClaims>();

      const tenantPolicyRow: {
        id: number;
        deniedTools: string[];
        maxSteps: number | null;
        maxTokens: number | null;
        maxRunSeconds: number | null;
      } = {
        id: 1,
        deniedTools: [],
        maxSteps: null,
        maxTokens: null,
        maxRunSeconds: null,
      };
      const m: any = {
        query: (sql?: string) =>
          Promise.resolve(
            typeof sql === 'string' && sql.includes('FROM role')
              ? [
                  {
                    maxSteps: 200,
                    maxTokens: 5_000_000,
                    maxRunSeconds: 14_400,
                    spaceQuotaBytes: 5_368_709_120,
                  },
                ]
              : [],
          ),
        createQueryBuilder: () => ({
          insert: () => ({
            into: () => ({
              values: (val: any) => ({
                orIgnore: () => ({
                  execute: () => {
                    const list = permSets.get(val.runId) ?? [];
                    if (!list.some((x) => x.hash === val.hash)) {
                      list.push({ id: permSeq++, ...val });
                      permSets.set(val.runId, list);
                    }
                    return Promise.resolve();
                  },
                }),
              }),
            }),
          }),
        }),
        getRepository: (entity: unknown) => {
          if (entity === User) {
            const getUser = (id: number) => ({
              id,
              status: { id: StatusEnum.active },
              ...(id === 2
                ? { department: { id: 12, ancestors: [1, 4, 12] } }
                : {}),
            });
            return {
              findOne: ({ where: { id } }: any) => Promise.resolve(getUser(id)),
              findOneBy: ({ id }: any) => Promise.resolve(getUser(id)),
            };
          }
          if (entity === Agent) {
            return {
              findOneBy: ({ id }: any) =>
                Promise.resolve(agents.get(id) ?? null),
            };
          }
          if (entity === AgentVersion) {
            return {
              findOneBy: ({ agent: { id }, version }: any) => {
                if (version !== 1) return Promise.resolve(null);
                const spec =
                  id === PAGE_BUILDER_AGENT_ID
                    ? pageBuilderSpec
                    : { ...parentSpec, id };
                return Promise.resolve({
                  version: 1,
                  spec: JSON.stringify(spec),
                });
              },
            };
          }
          if (entity === RunGrant) {
            return {
              findOneBy: ({ runId }: any) =>
                Promise.resolve(runs.get(runId) ?? null),
              save: (row: RunGrant) => {
                runs.set(row.runId, { ...row });
                return Promise.resolve({ ...row });
              },
            };
          }
          if (entity === RunPermissionSet) {
            return {
              findOne: ({ where: { runId } }: any) => {
                const list = permSets.get(runId) ?? [];
                return Promise.resolve(list[list.length - 1] ?? null);
              },
            };
          }
          if (entity === TenantPolicy) {
            return {
              findOneBy: () => Promise.resolve({ ...tenantPolicyRow }),
            };
          }
          if (entity === Space) {
            return {
              findOneBy: ({ id }: any) =>
                Promise.resolve(
                  id === 'spc_01' ? { id: 'spc_01', status: 'active' } : null,
                ),
            };
          }
          if (entity === SpaceMember) {
            return {
              findOneBy: ({ spaceId, subjectId }: any) =>
                Promise.resolve(
                  spaceId === 'spc_01' && subjectId === 1
                    ? { spaceId: 'spc_01', subjectId: 1, role: 'editor' }
                    : null,
                ),
            };
          }
          if (entity === SpaceAgent) {
            return {
              findOneBy: ({ spaceId, agentId }: any) =>
                Promise.resolve(
                  spaceId === 'spc_01' && agentId === 'sales-report'
                    ? { spaceId: 'spc_01', agentId: 'sales-report' }
                    : null,
                ),
            };
          }
          if (entity === SpaceConnection) {
            return { findBy: () => Promise.resolve([]) };
          }
          throw new Error(`unexpected repository: ${String(entity)}`);
        },
      };

      const ds: any = {
        manager: m,
        transaction: async <T>(fn: (mgr: any) => Promise<T>) => fn(m),
      };
      const authz: any = {
        permissionsOfUser: () =>
          Promise.resolve([
            'agent:run:harness',
            'agent:run:sales-report',
            'tool:use:fs.read',
            'tool:use:web.fetch',
            'connection:use:erp:stock.get',
          ]),
      };
      const tools: any = {
        listAutoAttach: () => Promise.resolve(defaultAutoAttach),
        check: (refs: string[]) =>
          Promise.resolve(
            refs.map((ref) => {
              if ((PAGE_SYSTEM_TOOL_KEYS as readonly string[]).includes(ref)) {
                return {
                  ref,
                  status: 'ok' as const,
                  riskClass: 'read' as const,
                  queue:
                    ref === 'page.review@1'
                      ? ('llm' as const)
                      : ('sandbox' as const),
                  systemOnly: true,
                  autoAttach: 'none' as const,
                  managedByPlatform: true,
                };
              }
              if (ref === PAGE_CREATE_TOOL_KEY) {
                return {
                  ref,
                  status: 'ok' as const,
                  riskClass: 'read' as const,
                  queue: 'system' as const,
                  systemOnly: false,
                  autoAttach: 'client-facing' as const,
                  managedByPlatform: true,
                };
              }
              if ((PLATFORM_DOC_TOOL_KEYS as readonly string[]).includes(ref)) {
                return {
                  ref,
                  status: 'ok' as const,
                  riskClass: 'read' as const,
                  queue: 'docs' as const,
                  systemOnly: false,
                  autoAttach: 'client-facing' as const,
                  managedByPlatform: true,
                };
              }
              if (ref === 'space.save_artifact@1') {
                return {
                  ref,
                  status: 'ok' as const,
                  riskClass: 'write' as const,
                  queue: 'space' as const,
                  systemOnly: false,
                  autoAttach: 'none' as const,
                  managedByPlatform: false,
                };
              }
              return {
                ref,
                status: 'ok' as const,
                riskClass: 'read' as const,
                queue: ref.startsWith('fs.')
                  ? ('device' as const)
                  : ('web-fetch' as const),
                systemOnly: false,
                autoAttach: 'none' as const,
                managedByPlatform: false,
              };
            }),
          ),
        availableWithQueueTo: (_granted: string[], refs: string[]) =>
          Promise.resolve(
            refs
              .filter((r) => r === 'fs.read@1' || r === 'web.fetch@1')
              .map((ref) => ({
                ref,
                riskClass: 'read' as const,
                queue:
                  ref === 'fs.read@1'
                    ? ('device' as const)
                    : ('web-fetch' as const),
                systemOnly: false,
              })),
          ),
      };
      const connections: any = {
        availableTo: (_granted: string[], refs: string[]) =>
          Promise.resolve(
            refs
              .filter((r) => r === 'mcp:erp/stock.get')
              .map((ref) => ({ ref, riskClass: 'read' as const })),
          ),
      };
      const keys: any = {
        sign: (_purpose: string, claims: CapabilityTokenClaims) => {
          const tok = `tok:${claims.run_id}:${claims.jti}`;
          issuedTokens.set(tok, claims);
          return Promise.resolve(tok);
        },
        verify: (_purpose: string, token: string) => {
          const c = issuedTokens.get(token);
          if (!c) return Promise.reject(new Error('invalid'));
          return Promise.resolve(c);
        },
      };
      const policy: any = { current: () => Promise.resolve(1) };
      const config: any = {
        getOrThrow: () => ({
          issuer: 'megabrain-cortex',
          tenant: 'acme',
          capabilityTokenTtlSec: 300,
          toolsHashThresholdBytes: 8192,
        }),
      };

      const svc = new RunsService(
        ds,
        authz,
        tools,
        connections,
        keys,
        policy,
        config,
      );

      // 1. Client-facing parent run gets page.create@1 + can_run_agents.
      const parentRes = await svc.authorize({
        runId: 'run-parent',
        userId: 'user:1',
        agentId: 'sales-report',
        version: 1,
        clientFacing: true,
      });
      const parentClaims = issuedTokens.get(parentRes.token)!;
      for (const key of [PAGE_CREATE_TOOL_KEY, ...PLATFORM_DOC_TOOL_KEYS]) {
        expect(parentClaims.tools?.map((t) => t.key)).toContain(key);
      }
      expect(parentClaims.can_run_agents).toEqual([PAGE_BUILDER_AGENT_ID]);

      // 2. Delegated page-builder child run bypasses narrowToParent and gets EXACTLY 7 page.*@1 tools.
      const childRes = await svc.authorize({
        runId: 'run-pb-1',
        userId: 'user:1',
        agentId: PAGE_BUILDER_AGENT_ID,
        version: 1,
        parentRunId: 'run-parent',
        dataSources: ['docs/sales.csv'],
      });
      const childClaims = issuedTokens.get(childRes.token)!;
      expect(childClaims.tools).toEqual(
        [...PAGE_SYSTEM_TOOL_KEYS].sort().map((key) => ({
          key,
          approval: 'never',
          risk: 'read',
        })),
      );
      expect(childClaims.can_run_agents).toBeUndefined();
      expect(childClaims.limits).toEqual({
        maxSteps: 80,
        maxTokens: 8_000_000,
        timeout: '15m',
      });
      expect(childClaims.space_access).toEqual({
        read: ['docs/sales.csv'],
        writePrefix: 'artifacts/page-builder/run-pb-1/',
      });

      // 2b. Tenant policy still caps page-builder maxTokens when explicitly set lower.
      tenantPolicyRow.maxTokens = 3_000_000;
      const cappedChildRes = await svc.authorize({
        runId: 'run-pb-capped',
        userId: 'user:1',
        agentId: PAGE_BUILDER_AGENT_ID,
        version: 1,
        parentRunId: 'run-parent',
      });
      expect(issuedTokens.get(cappedChildRes.token)!.limits).toEqual({
        maxSteps: 80,
        maxTokens: 3_000_000,
        timeout: '15m',
      });
      tenantPolicyRow.maxTokens = null;

      // 3. Anti-recursion: page-builder cannot delegate to page-builder.
      await expect(
        svc.authorize({
          runId: 'run-pb-rec',
          userId: 'user:1',
          agentId: PAGE_BUILDER_AGENT_ID,
          version: 1,
          parentRunId: 'run-pb-1',
        }),
      ).rejects.toMatchObject({ response: { code: 'forbidden' } });

      // 4. Headless parent (without page.create@1) cannot delegate to page-builder.
      await svc.authorize({
        runId: 'run-headless',
        userId: 'user:1',
        agentId: 'sales-report',
        version: 1,
        clientFacing: false,
      });
      await expect(
        svc.authorize({
          runId: 'run-pb-no-perm',
          userId: 'user:1',
          agentId: PAGE_BUILDER_AGENT_ID,
          version: 1,
          parentRunId: 'run-headless',
        }),
      ).rejects.toMatchObject({ response: { code: 'forbidden' } });

      // 5. Foreign user parent -> 404 not_found.
      await expect(
        svc.authorize({
          runId: 'run-pb-other-user',
          userId: 'user:2',
          agentId: PAGE_BUILDER_AGENT_ID,
          version: 1,
          parentRunId: 'run-parent',
        }),
      ).rejects.toMatchObject({ response: { code: 'not_found' } });

      // 6. Direct headless page-builder without parentRunId and without clientFacing=true -> 403.
      await expect(
        svc.authorize({
          runId: 'run-pb-headless',
          userId: 'user:1',
          agentId: PAGE_BUILDER_AGENT_ID,
          version: 1,
        }),
      ).rejects.toMatchObject({ response: { code: 'forbidden' } });

      // 7. Direct clientFacing=true launch of page-builder succeeds with empty space_access.read.
      const directRes = await svc.authorize({
        runId: 'run-pb-direct',
        userId: 'user:1',
        agentId: PAGE_BUILDER_AGENT_ID,
        version: 1,
        clientFacing: true,
      });
      expect(issuedTokens.get(directRes.token)!.space_access).toEqual({
        read: [],
        writePrefix: 'artifacts/page-builder/run-pb-direct/',
      });

      // 8. Space parent -> delegated page-builder gets space_role='agent' without SpaceAgent, rejects spaceId mismatch.
      await svc.authorize({
        runId: 'run-space-parent',
        userId: 'user:1',
        agentId: 'sales-report',
        version: 1,
        spaceId: 'spc_01',
      });
      await expect(
        svc.authorize({
          runId: 'run-pb-bad-space',
          userId: 'user:1',
          agentId: PAGE_BUILDER_AGENT_ID,
          version: 1,
          parentRunId: 'run-space-parent',
          spaceId: 'spc_other',
        }),
      ).rejects.toMatchObject({ response: { code: 'forbidden' } });
      const spaceChild = await svc.authorize({
        runId: 'run-pb-space',
        userId: 'user:1',
        agentId: PAGE_BUILDER_AGENT_ID,
        version: 1,
        parentRunId: 'run-space-parent',
        spaceId: 'spc_01',
        dataSources: [],
      });
      expect(issuedTokens.get(spaceChild.token)).toMatchObject({
        space_id: 'shared:spc_01',
        space_role: 'agent',
        space_access: {
          read: [],
          writePrefix: 'artifacts/page-builder/run-pb-space/',
        },
      });

      // 9. Renew on page-builder preserves space_access.read from run_grant.
      const childRenewed = await svc.renew('run-pb-1', childRes.token);
      expect(issuedTokens.get(childRenewed.token)!.space_access).toEqual({
        read: ['docs/sales.csv'],
        writePrefix: 'artifacts/page-builder/run-pb-1/',
      });

      // 10. Emergency stop of page-builder: renew on page-builder -> 403 agent_stopped; renew on parent strips page.create@1.
      agents.get(PAGE_BUILDER_AGENT_ID)!.status = 'stopped';
      await expect(
        svc.renew('run-pb-1', childRenewed.token),
      ).rejects.toMatchObject({
        response: { code: 'agent_stopped' },
      });
      const parentAfterStop = await svc.renew('run-parent', parentRes.token);
      expect(
        issuedTokens
          .get(parentAfterStop.token)!
          .tools?.some((t) => t.key === PAGE_CREATE_TOOL_KEY),
      ).toBe(false);
      for (const key of PLATFORM_DOC_TOOL_KEYS) {
        expect(
          issuedTokens
            .get(parentAfterStop.token)!
            .tools?.some((t) => t.key === key),
        ).toBe(true);
      }
      expect(
        issuedTokens.get(parentAfterStop.token)!.can_run_agents,
      ).toBeUndefined();

      // 11. Resume restores page.create@1 on parent renew.
      agents.get(PAGE_BUILDER_AGENT_ID)!.status = 'active';
      const parentAfterResume = await svc.renew(
        'run-parent',
        parentAfterStop.token,
      );
      expect(
        issuedTokens
          .get(parentAfterResume.token)!
          .tools?.some((t) => t.key === PAGE_CREATE_TOOL_KEY),
      ).toBe(true);
      expect(issuedTokens.get(parentAfterResume.token)!.can_run_agents).toEqual(
        [PAGE_BUILDER_AGENT_ID],
      );

      // 12. Renewable quotas integration (token-quotas): JWT quota claim + 429 quota_exceeded on authorize/renew.
      let quotaVerdict: {
        exhausted: boolean;
        budget?: any;
        exceeded?: any;
      } = {
        exhausted: false,
        budget: {
          remainingUnits: 12_500,
          limitingScope: 'user',
          limitingWindow: 'session',
          resetsAt: '2026-12-12T20:00:00.000Z',
          weights: {
            input: 0.25,
            cachedInput: 0.05,
            output: 1,
            modelMultiplier: 1,
          },
        },
      };
      const quotaSvc = new RunsService(
        ds,
        authz,
        tools,
        connections,
        keys,
        policy,
        config,
        { checkForRun: jest.fn(() => Promise.resolve(quotaVerdict)) } as any,
      );
      const withQuota = await quotaSvc.authorize({
        runId: 'run-quota-ok',
        userId: 'user:1',
        agentId: 'sales-report',
        version: 1,
      });
      expect(issuedTokens.get(withQuota.token)!.quota).toEqual(
        quotaVerdict.budget,
      );

      // Exhausted -> 429 quota_exceeded on both authorize and renew
      const exceededDetail = {
        scope: 'department',
        window: 'weekly',
        limit: 50_000,
        used: 50_000,
        remaining: 0,
        resetsAt: '2026-12-14T00:00:00.000Z',
        departmentName: 'Sales',
      };
      quotaVerdict = { exhausted: true, exceeded: exceededDetail };
      await expect(
        quotaSvc.authorize({
          runId: 'run-quota-blocked',
          userId: 'user:1',
          agentId: 'sales-report',
          version: 1,
        }),
      ).rejects.toMatchObject({
        status: 429,
        response: { code: 'quota_exceeded', quota: exceededDetail },
      });
      await expect(
        quotaSvc.renew('run-quota-ok', withQuota.token),
      ).rejects.toMatchObject({
        status: 429,
        response: { code: 'quota_exceeded', quota: exceededDetail },
      });

      // No limits configured -> quota claim omitted
      quotaVerdict = { exhausted: false };
      const unlimited = await quotaSvc.authorize({
        runId: 'run-quota-unlimited',
        userId: 'user:1',
        agentId: 'sales-report',
        version: 1,
      });
      expect(issuedTokens.get(unlimited.token)!.quota).toBeUndefined();

      // 13. Space Context (`space-context-stage-1`): dept_ancestors claim populated when user has department and omitted otherwise.
      expect(issuedTokens.get(unlimited.token)!.dept_ancestors).toBeUndefined();
      const withDept = await svc.authorize({
        runId: 'run-dept-ctx',
        userId: 'user:2',
        agentId: 'sales-report',
        version: 1,
      });
      expect(issuedTokens.get(withDept.token)!.dept_ancestors).toEqual([
        1, 4, 12,
      ]);
      const renewedDept = await svc.renew('run-dept-ctx', withDept.token);
      expect(issuedTokens.get(renewedDept.token)!.dept_ancestors).toEqual([
        1, 4, 12,
      ]);
    });

    it('Этап 3: context.save@1 и context.share@1 получают approval=always без ослабления из AgentSpec и изолированы от headless и page-builder', async () => {
      expect(autoAttachApproval(CONTEXT_SEARCH_TOOL_KEY, 'read')).toBe('never');
      expect(autoAttachApproval(CONTEXT_SAVE_TOOL_KEY, 'write')).toBe('always');
      expect(autoAttachApproval(CONTEXT_SHARE_TOOL_KEY, 'write')).toBe(
        'always',
      );
      // Even if risk were hypothetically read, context.share@1 is ALWAYS 'always'
      expect(autoAttachApproval(CONTEXT_SHARE_TOOL_KEY, 'read')).toBe('always');
      expect(isForbiddenPageBuilderTool(CONTEXT_SAVE_TOOL_KEY, 'space')).toBe(
        true,
      );
      expect(isForbiddenPageBuilderTool(CONTEXT_SHARE_TOOL_KEY, 'space')).toBe(
        true,
      );

      const weakenedSpec = {
        ...sampleSpec,
        tools: [
          ...sampleSpec.tools,
          // AgentSpec attempts to weaken context.share@1 and context.save@1 to approval: 'never'
          { ref: `registry:${CONTEXT_SHARE_TOOL_KEY}`, approval: 'never' },
          { ref: `registry:${CONTEXT_SAVE_TOOL_KEY}`, approval: 'never' },
        ],
      };
      const contextAutoAttach = [
        {
          ref: CONTEXT_SEARCH_TOOL_KEY,
          riskClass: 'read' as const,
          queue: 'space' as const,
          managedByPlatform: true,
        },
        {
          ref: CONTEXT_READ_TOOL_KEY,
          riskClass: 'read' as const,
          queue: 'space' as const,
          managedByPlatform: true,
        },
        {
          ref: CONTEXT_LIST_TOOL_KEY,
          riskClass: 'read' as const,
          queue: 'space' as const,
          managedByPlatform: true,
        },
        {
          ref: CONTEXT_QUERY_TOOL_KEY,
          riskClass: 'read' as const,
          queue: 'docs' as const,
          managedByPlatform: true,
        },
        {
          ref: CONTEXT_SAVE_TOOL_KEY,
          riskClass: 'write' as const,
          queue: 'space' as const,
          managedByPlatform: true,
        },
        {
          ref: CONTEXT_SHARE_TOOL_KEY,
          riskClass: 'write' as const,
          queue: 'space' as const,
          managedByPlatform: true,
        },
      ];
      const { svc, m } = makeService([], {
        spec: weakenedSpec,
        autoAttach: contextAutoAttach,
      });

      const granted = await svc.compute(m, {
        userId: 1,
        agentId: 'agent-1',
        version: 1,
        clientFacing: true,
        spaceId: 'spc_1',
      });
      expect(granted.tools).toContainEqual({
        key: CONTEXT_SEARCH_TOOL_KEY,
        approval: 'never',
        risk: 'read',
      });
      expect(granted.tools).toContainEqual({
        key: CONTEXT_QUERY_TOOL_KEY,
        approval: 'never',
        risk: 'read',
      });
      expect(isForbiddenPageBuilderTool(CONTEXT_QUERY_TOOL_KEY, 'docs')).toBe(
        true,
      );
      expect(granted.tools).toContainEqual({
        key: CONTEXT_SAVE_TOOL_KEY,
        approval: 'always',
        risk: 'write',
      });
      expect(granted.tools).toContainEqual({
        key: CONTEXT_SHARE_TOOL_KEY,
        approval: 'always',
        risk: 'write',
      });

      // Headless run must NOT receive context.save@1 or context.share@1
      const headless = await svc.compute(m, {
        userId: 1,
        agentId: 'agent-1',
        version: 1,
        clientFacing: false,
      });
      expect(
        headless.tools.some(
          (t) =>
            t.key === CONTEXT_SAVE_TOOL_KEY || t.key === CONTEXT_SHARE_TOOL_KEY,
        ),
      ).toBe(false);
    });
  });

  describe('Stage 5: context_policy & has_external_tools (including tools_hash)', () => {
    it('embeds context_policy and has_external_tools=true even when tools overflow into tools_hash', async () => {
      const issued: CapabilityTokenClaims[] = [];
      const customPolicy = {
        blockConfidentialWithExternalTools: true,
        defaultSensitivity: 'internal' as const,
        allowDepartmentPublishByUnitHead: true,
        defaultExpirationDays: null,
        allowExternalShare: false,
      };
      const fakeManager: any = {
        getRepository: (entity: unknown) => {
          if (entity === TenantPolicy) {
            return {
              findOneBy: () =>
                Promise.resolve({
                  id: 1,
                  deniedTools: [],
                  maxSteps: null,
                  maxTokens: null,
                  maxRunSeconds: null,
                  contextPolicy: customPolicy,
                }),
              create: (x: unknown) => x,
            };
          }
          return { findOneBy: () => Promise.resolve(null) };
        },
        createQueryBuilder: () => ({
          insert: () => ({
            into: () => ({
              values: () => ({
                orIgnore: () => ({ execute: () => Promise.resolve() }),
              }),
            }),
          }),
        }),
        query: () => Promise.resolve([]),
      };
      const keys: any = {
        sign: (_purpose: string, claims: CapabilityTokenClaims) => {
          issued.push(claims);
          return Promise.resolve('jwt-cap-token');
        },
      };
      const policy: any = { current: () => Promise.resolve(5) };
      const config: any = {
        getOrThrow: () => ({
          issuer: 'megabrain-cortex',
          tenant: 'acme',
          capabilityTokenTtlSec: 300,
          // Force tools_hash mode even for 2 tools!
          toolsHashThresholdBytes: 1,
        }),
      };

      const svc = new RunsService(
        { manager: fakeManager } as any,
        {} as any,
        {} as any,
        {} as any,
        keys,
        policy,
        config,
      );

      await (svc as any).issue(
        fakeManager,
        { runId: 'run-ext-hash', userId: 7, agentId: 'harness', version: 1 },
        {
          tools: [
            { key: 'context.search@1', approval: 'never', risk: 'read' },
            { key: 'mcp:mail/send', approval: 'always', risk: 'external' },
          ],
          dropped: [],
          limits: { maxSteps: 10, maxTokens: 10000, timeout: '60s' },
          model: { provider: 'deepseek', id: 'deepseek-chat' },
        },
      );

      expect(issued).toHaveLength(1);
      expect(issued[0]?.tools).toBeUndefined();
      expect(issued[0]?.tools_hash).toBeTruthy();
      expect(issued[0]?.has_external_tools).toBe(true);
      expect(issued[0]?.context_policy).toEqual(customPolicy);
    });
  });

  describe('Single-query dept_ancestors & no duplicate reads in authorize/renew/upgrade', () => {
    it('loads dept_ancestors in 1 SQL JOIN query and reads AgentVersion, permissionsOfUser, and TenantPolicy at most once per call', async () => {
      const issued = new Map<string, CapabilityTokenClaims>();
      const runs = new Map<string, RunGrant>();
      const specV1 = {
        id: 'sales-report',
        version: 1,
        owner: { tenant: 'acme', createdBy: 'user:1' },
        model: { provider: 'deepseek', id: 'deepseek-chat' },
        instructions: 'blob://sales.md',
        tools: [{ ref: 'registry:web.fetch@1' }],
        limits: { maxSteps: 20, maxTokens: 10000, timeout: '5m' },
      };
      const specV2 = { ...specV1, version: 2 };

      const userFindOne = jest.fn().mockResolvedValue({
        id: 2,
        status: { id: StatusEnum.active },
      });
      const userFindOneBy = jest.fn();
      const agentVersionFindOneBy = jest.fn(({ version }: any) =>
        Promise.resolve(
          version === 2
            ? { version: 2, spec: JSON.stringify(specV2) }
            : { version: 1, spec: JSON.stringify(specV1) },
        ),
      );
      const tenantPolicyFindOneBy = jest.fn().mockResolvedValue({
        id: 1,
        deniedTools: [],
        maxSteps: null,
        maxTokens: null,
        maxRunSeconds: null,
        contextPolicy: { allowExternalShare: false },
      });
      const rawQuery = jest.fn((sql: string, params?: unknown[]) => {
        if (sql.includes('JOIN "departments"')) {
          expect(params).toEqual([2]);
          return Promise.resolve([{ ancestors: [1, 4, 12], departmentId: 12 }]);
        }
        return Promise.resolve([]);
      });

      const m: any = {
        query: rawQuery,
        createQueryBuilder: () => ({
          insert: () => ({
            into: () => ({
              values: () => ({
                orIgnore: () => ({ execute: () => Promise.resolve() }),
              }),
            }),
          }),
        }),
        getRepository: (entity: unknown) => {
          if (entity === User) {
            return { findOne: userFindOne, findOneBy: userFindOneBy };
          }
          if (entity === Agent) {
            return {
              findOneBy: () =>
                Promise.resolve({
                  id: 'sales-report',
                  origin: 'tenant',
                  kind: 'custom',
                  status: 'active',
                  currentVersion: 2,
                }),
            };
          }
          if (entity === AgentVersion) {
            return { findOneBy: agentVersionFindOneBy };
          }
          if (entity === TenantPolicy) {
            return { findOneBy: tenantPolicyFindOneBy };
          }
          if (entity === RunGrant) {
            return {
              findOneBy: ({ runId }: any) =>
                Promise.resolve(runs.get(runId) ?? null),
              save: (row: RunGrant) => {
                runs.set(row.runId, { ...row });
                return Promise.resolve({ ...row });
              },
            };
          }
          throw new Error(`unexpected repository: ${String(entity)}`);
        },
      };

      const ds: any = {
        manager: m,
        transaction: async <T>(fn: (mgr: any) => Promise<T>) => fn(m),
      };
      const permissionsOfUser = jest
        .fn()
        .mockResolvedValue(['agent:run:sales-report', 'tool:use:web.fetch']);
      const authz: any = { permissionsOfUser };
      const tools: any = {
        listAutoAttach: () => Promise.resolve([]),
        availableWithQueueTo: (_granted: string[], refs: string[]) =>
          Promise.resolve(
            refs.map((ref) => ({
              ref,
              riskClass: 'external' as const,
              queue: 'web-fetch' as const,
              systemOnly: false,
            })),
          ),
      };
      const connections: any = {
        availableTo: () => Promise.resolve([]),
      };
      const keys: any = {
        sign: (_purpose: string, claims: CapabilityTokenClaims) => {
          const tok = `tok:${claims.run_id}:${claims.agent.version}:${claims.jti}`;
          issued.set(tok, claims);
          return Promise.resolve(tok);
        },
        verify: (_purpose: string, token: string) =>
          Promise.resolve(issued.get(token)),
      };
      const policy: any = { current: () => Promise.resolve(7) };
      const config: any = {
        getOrThrow: () => ({
          issuer: 'megabrain-cortex',
          tenant: 'acme',
          capabilityTokenTtlSec: 300,
          toolsHashThresholdBytes: 8192,
        }),
      };

      const svc = new RunsService(
        ds,
        authz,
        tools,
        connections,
        keys,
        policy,
        config,
      );

      // 1. authorize
      const authRes = await svc.authorize({
        runId: 'run-opt-1',
        userId: 'user:2',
        agentId: 'sales-report',
        version: 1,
      });
      const authClaims = issued.get(authRes.token)!;
      expect(authClaims.dept_ancestors).toEqual([1, 4, 12]);
      expect(authClaims.has_external_tools).toBe(true);
      expect(authClaims.context_policy?.allowExternalShare).toBe(false);
      expect(authClaims.pv).toBe(7);
      expect(agentVersionFindOneBy).toHaveBeenCalledTimes(1);
      expect(permissionsOfUser).toHaveBeenCalledTimes(1);
      expect(tenantPolicyFindOneBy).toHaveBeenCalledTimes(1);
      expect(userFindOne).toHaveBeenCalledTimes(1);
      expect(userFindOneBy).not.toHaveBeenCalled();
      expect(
        rawQuery.mock.calls.filter(([sql]) =>
          String(sql).includes('JOIN "departments"'),
        ),
      ).toHaveLength(1);

      // Reset counters and check renew
      agentVersionFindOneBy.mockClear();
      permissionsOfUser.mockClear();
      tenantPolicyFindOneBy.mockClear();
      userFindOne.mockClear();
      rawQuery.mockClear();

      const renewRes = await svc.renew('run-opt-1', authRes.token);
      expect(issued.get(renewRes.token)!.dept_ancestors).toEqual([1, 4, 12]);
      expect(agentVersionFindOneBy).toHaveBeenCalledTimes(1);
      expect(permissionsOfUser).toHaveBeenCalledTimes(1);
      expect(tenantPolicyFindOneBy).toHaveBeenCalledTimes(1);
      expect(userFindOne).toHaveBeenCalledTimes(1);
      expect(userFindOneBy).not.toHaveBeenCalled();
      expect(
        rawQuery.mock.calls.filter(([sql]) =>
          String(sql).includes('JOIN "departments"'),
        ),
      ).toHaveLength(1);

      // Reset counters and check upgrade
      agentVersionFindOneBy.mockClear();
      permissionsOfUser.mockClear();
      tenantPolicyFindOneBy.mockClear();
      userFindOne.mockClear();
      rawQuery.mockClear();

      const upgradeRes = await svc.upgrade('run-opt-1', renewRes.token, 2);
      const upClaims = issued.get(upgradeRes.token)!;
      expect(upClaims.agent).toEqual({ id: 'sales-report', version: 2 });
      expect(upClaims.dept_ancestors).toEqual([1, 4, 12]);
      expect(agentVersionFindOneBy).toHaveBeenCalledTimes(1);
      expect(permissionsOfUser).toHaveBeenCalledTimes(1);
      expect(tenantPolicyFindOneBy).toHaveBeenCalledTimes(1);
      expect(userFindOne).toHaveBeenCalledTimes(1);
      expect(userFindOneBy).not.toHaveBeenCalled();
      expect(
        rawQuery.mock.calls.filter(([sql]) =>
          String(sql).includes('JOIN "departments"'),
        ),
      ).toHaveLength(1);
    });
  });
});
