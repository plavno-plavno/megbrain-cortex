import { AgentVersion } from '@modules/agents/agent.entity';
import { SpaceAgent } from '@modules/spaces/entities/space-agent.entity';
import { SpaceConnection } from '@modules/spaces/entities/space-connection.entity';
import { SpaceMember } from '@modules/spaces/entities/space-member.entity';
import { Space } from '@modules/spaces/entities/space.entity';
import { TenantPolicy } from './run.entity';
import { RunsService } from './runs.service';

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

  function makeService(
    spaceConns: { connectionId: string; allowedTools: string[] | null }[],
  ) {
    const m: any = {
      query: () => Promise.resolve([]),
      getRepository: (entity: unknown) => {
        if (entity === AgentVersion) {
          return {
            findOneBy: () =>
              Promise.resolve({ spec: JSON.stringify(sampleSpec) }),
          };
        }
        if (entity === TenantPolicy) {
          return {
            findOneBy: () =>
              Promise.resolve({
                id: 1,
                deniedTools: [],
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
              findOneBy: () => Promise.resolve({ id: 'spc_test', status: 'active' }),
            };
          }
          if (entity === SpaceMember) {
            return {
              findOneBy: () =>
                Promise.resolve(
                  opts.role ? { spaceId: 'spc_test', subjectId: 2, role: opts.role } : null,
                ),
            };
          }
          if (entity === SpaceAgent) {
            return {
              findOneBy: () =>
                Promise.resolve(opts.attached ? { spaceId: 'spc_test', agentId: 'sales-report' } : null),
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
      await expect(svc.admitSpace(m, 2, 'harness', 'spc_test')).resolves.toBe('editor');
    });

    it('отклоняет viewer даже для harness и неприкреплённых обычных агентов для editor', async () => {
      const { svc: viewerSvc, m: viewerM } = makeAdmitMgr({ role: 'viewer', attached: false });
      await expect(viewerSvc.admitSpace(viewerM, 2, 'harness', 'spc_test')).rejects.toMatchObject({
        response: { code: 'forbidden' },
      });

      const { svc: editorSvc, m: editorM } = makeAdmitMgr({ role: 'editor', attached: false });
      await expect(editorSvc.admitSpace(editorM, 2, 'sales-report', 'spc_test')).rejects.toMatchObject({
        response: { code: 'forbidden', message: 'agent is not attached to space' },
      });
    });
  });
});
