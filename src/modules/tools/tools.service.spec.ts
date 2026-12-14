import { ForbiddenException } from '@nestjs/common';
import {
  PAGE_CREATE_TOOL_KEY,
  PAGE_SYSTEM_TOOL_KEYS,
} from '@megabrain/contracts/cortex';
import { InternalError } from '@modules/technical-accounts/internal-error';
import { BuiltinTool } from './builtin-tool.entity';
import {
  CONTEXT_LIST_TOOL_KEY,
  CONTEXT_READ_TOOL_KEY,
  CONTEXT_SEARCH_TOOL_KEY,
  DOC_CREATE_TOOL_KEY,
  DOC_EDIT_TOOL_KEY,
  DOC_READ_TOOL_KEY,
  DOCX_MEDIA_TYPE,
  PLATFORM_CLIENT_FACING_TOOL_KEYS,
  PLATFORM_CONTEXT_RELEASE,
  PLATFORM_CONTEXT_TOOLS,
  PLATFORM_CONTEXT_TOOL_KEYS,
  PLATFORM_DOC_RELEASE,
  PLATFORM_DOC_TOOLS,
  PLATFORM_DOC_TOOL_KEYS,
  PLATFORM_PAGE_TOOLS,
  PLATFORM_TOOLS,
} from './platform-tools';
import { ToolsService } from './tools.service';

describe('ToolsService & PLATFORM_TOOLS', () => {
  function makeHarness(initial: Partial<BuiltinTool>[] = []) {
    const store = new Map<string, BuiltinTool>();
    let seq = 1;
    for (const item of initial) {
      const row = {
        id: seq++,
        name: item.name!,
        version: item.version!,
        queue: item.queue!,
        description: item.description ?? '',
        riskClass: item.riskClass ?? null,
        systemOnly: item.systemOnly ?? false,
        autoAttach: item.autoAttach ?? 'none',
        managedByPlatform: item.managedByPlatform ?? false,
        inputSchema: item.inputSchema ?? null,
        outputSchema: item.outputSchema ?? null,
        release: item.release ?? 'test-1',
        registeredAt: new Date(),
        updatedAt: new Date(),
      } as BuiltinTool;
      store.set(`${row.name}@${row.version}`, row);
    }

    const repo = {
      findOneBy: (where: { name: string; version: number }) =>
        Promise.resolve(store.get(`${where.name}@${where.version}`) ?? null),
      find: () => Promise.resolve([...store.values()]),
      insert: (row: Partial<BuiltinTool>) => {
        const key = `${row.name}@${row.version}`;
        store.set(key, {
          id: seq++,
          description: '',
          riskClass: null,
          systemOnly: false,
          autoAttach: 'none',
          managedByPlatform: false,
          inputSchema: null,
          outputSchema: null,
          registeredAt: new Date(),
          updatedAt: new Date(),
          ...row,
        } as BuiltinTool);
        return Promise.resolve();
      },
      save: (row: BuiltinTool) => {
        store.set(`${row.name}@${row.version}`, row);
        return Promise.resolve(row);
      },
    };

    const manager: any = {
      query: () => Promise.resolve([]),
      getRepository: (entity: unknown) => {
        if (entity === BuiltinTool) return repo;
        throw new Error(`unexpected entity: ${String(entity)}`);
      },
    };
    const ds: any = {
      manager,
      getRepository: manager.getRepository,
      transaction: async <T>(fn: (m: any) => Promise<T>) => fn(manager),
    };
    const audit: any = { record: jest.fn().mockResolvedValue(undefined) };
    const policy: any = { bump: jest.fn().mockResolvedValue(2) };
    const svc = new ToolsService(ds, audit, policy);
    return { svc, store, audit, policy, manager };
  }

  it('PLATFORM_PAGE_TOOLS содержит ровно 8 платформенных инструментов с корректными очередями и схемами', () => {
    expect(PLATFORM_PAGE_TOOLS).toHaveLength(8);
    const byKey = new Map(
      PLATFORM_PAGE_TOOLS.map((t) => [`${t.name}@${t.version}`, t]),
    );
    const create = byKey.get(PAGE_CREATE_TOOL_KEY);
    expect(create).toMatchObject({
      queue: 'system',
      riskClass: 'read',
      systemOnly: false,
      autoAttach: 'client-facing',
      managedByPlatform: true,
    });
    expect(create?.inputSchema).toMatchObject({
      required: ['brief'],
      properties: expect.objectContaining({
        brief: expect.any(Object),
        kind: expect.any(Object),
        title: expect.any(Object),
        data: expect.any(Object),
        locale: expect.any(Object),
        revise: expect.any(Object),
        maxIterations: expect.any(Object),
      }),
    });
    expect(create?.outputSchema).toMatchObject({
      required: ['status', 'iterations', 'summary', 'childRunId'],
      properties: expect.objectContaining({
        status: expect.any(Object),
        artifact: expect.any(Object),
        report: expect.any(Object),
        iterations: expect.any(Object),
        summary: expect.any(Object),
        childRunId: expect.any(Object),
      }),
    });

    for (const key of PAGE_SYSTEM_TOOL_KEYS) {
      const t = byKey.get(key);
      expect(t).toBeDefined();
      expect(t?.systemOnly).toBe(true);
      expect(t?.autoAttach).toBe('none');
      expect(t?.managedByPlatform).toBe(true);
      expect(t?.riskClass).toBe('read');
      expect(t?.queue).toBe(key === 'page.review@1' ? 'llm' : 'sandbox');
    }
  });

  it('register принимает queue=sandbox и systemOnly, сохраняет платформенные флаги при повторной регистрации и даёт 409 при конфликте очереди', async () => {
    const { svc, store } = makeHarness(
      PLATFORM_PAGE_TOOLS.map((t) => ({ ...t, release: 'platform:1' })),
    );

    const res1 = await svc.register(
      {
        release: 'workers-2026.12.11',
        tools: [
          {
            name: 'page.build',
            version: 1,
            queue: 'sandbox',
            description: 'worker desc',
            systemOnly: true,
          },
          {
            name: 'page.custom_probe',
            version: 1,
            queue: 'sandbox',
            systemOnly: true,
          },
        ],
      },
      'technical:workers',
    );
    expect(res1).toEqual({ registered: 1, unchanged: 1 });
    // Existing platform tool keeps all platform metadata intact.
    expect(store.get('page.build@1')).toMatchObject({
      queue: 'sandbox',
      riskClass: 'read',
      systemOnly: true,
      managedByPlatform: true,
    });
    // Newly registered sandbox tool stores queue and systemOnly.
    expect(store.get('page.custom_probe@1')).toMatchObject({
      queue: 'sandbox',
      riskClass: null,
      systemOnly: true,
      managedByPlatform: false,
    });

    // Queue mismatch still triggers 409 tool_conflict.
    await expect(
      svc.register(
        {
          release: 'workers-bad',
          tools: [{ name: 'page.build', version: 1, queue: 'system' }],
        },
        'technical:workers',
      ),
    ).rejects.toBeInstanceOf(InternalError);
  });

  it('setRiskClass отклоняет изменение платформенного инструмента с 403 platform_tool_immutable', async () => {
    const { svc, store, policy } = makeHarness([
      ...PLATFORM_PAGE_TOOLS,
      { name: 'doc.parse', version: 1, queue: 'docs', riskClass: 'read' },
    ]);

    await expect(
      svc.setRiskClass('page.create', 1, 'write', 'user:1'),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      svc.setRiskClass('page.create', 1, 'write', 'user:1'),
    ).rejects.toMatchObject({
      response: { code: 'platform_tool_immutable' },
    });
    expect(store.get('page.create@1')?.riskClass).toBe('read');
    expect(policy.bump).not.toHaveBeenCalled();

    // Ordinary tool still updates normally.
    const updated = await svc.setRiskClass('doc.parse', 1, 'write', 'user:1');
    expect(updated?.riskClass).toBe('write');
    expect(policy.bump).toHaveBeenCalledTimes(1);
  });

  it('check возвращает systemOnly/autoAttach/managedByPlatform, а availableWithQueueTo исключает systemOnly', async () => {
    const { svc } = makeHarness([
      ...PLATFORM_PAGE_TOOLS,
      { name: 'web.fetch', version: 1, queue: 'web-fetch', riskClass: 'read' },
      { name: 'draft.tool', version: 1, queue: 'docs', riskClass: null },
      {
        name: 'sys.unclassified',
        version: 1,
        queue: 'sandbox',
        riskClass: null,
        systemOnly: true,
      },
    ]);

    const checks = await svc.check([
      'page.create@1',
      'page.write_files@1',
      'draft.tool@1',
      'sys.unclassified@1',
      'missing@1',
    ]);
    expect(checks).toEqual([
      {
        ref: 'page.create@1',
        status: 'ok',
        riskClass: 'read',
        queue: 'system',
        systemOnly: false,
        autoAttach: 'client-facing',
        managedByPlatform: true,
      },
      {
        ref: 'page.write_files@1',
        status: 'ok',
        riskClass: 'read',
        queue: 'sandbox',
        systemOnly: true,
        autoAttach: 'none',
        managedByPlatform: true,
      },
      { ref: 'draft.tool@1', status: 'no_risk_class' },
      { ref: 'sys.unclassified@1', status: 'no_risk_class', systemOnly: true },
      { ref: 'missing@1', status: 'unknown' },
    ]);

    const avail = await svc.availableWithQueueTo(
      ['tool:use:web.fetch', 'tool:use:page.write_files'],
      ['web.fetch@1', 'page.write_files@1'],
    );
    expect(avail.map((a) => a.ref)).toEqual(['web.fetch@1']);
  });

  it('PLATFORM_DOC_TOOLS содержит 3 платформенных инструмента DOCX с очередью docs и JSON-схемами', () => {
    expect(PLATFORM_DOC_RELEASE).toBe('platform:docx-editor@1');
    expect(PLATFORM_DOC_TOOLS).toHaveLength(3);
    expect(PLATFORM_CONTEXT_TOOLS).toHaveLength(3);
    expect(PLATFORM_TOOLS).toHaveLength(14);
    expect(PLATFORM_DOC_TOOL_KEYS).toEqual([
      DOC_CREATE_TOOL_KEY,
      DOC_READ_TOOL_KEY,
      DOC_EDIT_TOOL_KEY,
    ]);
    expect(PLATFORM_CLIENT_FACING_TOOL_KEYS).toEqual([
      PAGE_CREATE_TOOL_KEY,
      DOC_CREATE_TOOL_KEY,
      DOC_READ_TOOL_KEY,
      DOC_EDIT_TOOL_KEY,
      CONTEXT_SEARCH_TOOL_KEY,
      CONTEXT_READ_TOOL_KEY,
      CONTEXT_LIST_TOOL_KEY,
    ]);

    const byKey = new Map(
      PLATFORM_DOC_TOOLS.map((t) => [`${t.name}@${t.version}`, t]),
    );
    for (const key of PLATFORM_DOC_TOOL_KEYS) {
      const t = byKey.get(key);
      expect(t).toMatchObject({
        queue: 'docs',
        riskClass: 'read',
        systemOnly: false,
        autoAttach: 'client-facing',
        managedByPlatform: true,
      });
      expect(t?.inputSchema).toBeTruthy();
      expect(t?.outputSchema).toBeTruthy();
    }

    const create = byKey.get(DOC_CREATE_TOOL_KEY)!;
    expect(create.inputSchema).toMatchObject({
      type: 'object',
      additionalProperties: false,
      required: ['blueprint'],
      properties: expect.objectContaining({
        blueprint: expect.objectContaining({
          required: ['version', 'meta', 'blocks'],
        }),
        slug: expect.any(Object),
        targetPath: expect.any(Object),
        verifyVisual: expect.any(Object),
      }),
    });
    expect(create.outputSchema).toMatchObject({
      type: 'object',
      additionalProperties: false,
      required: [
        'path',
        'title',
        'sha256',
        'wordCount',
        'sectionsCount',
        'visualStatus',
      ],
      properties: expect.objectContaining({
        artifact: expect.objectContaining({
          properties: expect.objectContaining({
            mediaType: { const: DOCX_MEDIA_TYPE },
          }),
        }),
      }),
    });

    const read = byKey.get(DOC_READ_TOOL_KEY)!;
    expect(read.inputSchema).toMatchObject({
      type: 'object',
      additionalProperties: false,
      required: ['path'],
      properties: expect.objectContaining({
        path: expect.any(Object),
        versionId: expect.any(Object),
      }),
    });
    expect(read.outputSchema).toMatchObject({
      type: 'object',
      additionalProperties: false,
      required: [
        'path',
        'sha256',
        'fidelity',
        'warnings',
        'untrusted',
        'meta',
        'blocks',
      ],
      properties: expect.objectContaining({
        untrusted: { const: true },
        fidelity: { type: 'string', enum: ['lossless', 'imported'] },
      }),
    });

    const edit = byKey.get(DOC_EDIT_TOOL_KEY)!;
    expect(edit.inputSchema).toMatchObject({
      type: 'object',
      additionalProperties: false,
      required: ['path', 'expectedSha256', 'ops'],
      properties: expect.objectContaining({
        path: expect.any(Object),
        expectedSha256: expect.objectContaining({
          pattern: '^[0-9a-f]{64}$',
        }),
        ops: expect.objectContaining({
          minItems: 1,
          maxItems: 200,
        }),
        verifyVisual: expect.any(Object),
      }),
    });
    expect(edit.outputSchema).toMatchObject({
      type: 'object',
      additionalProperties: false,
      required: ['path', 'sha256', 'versionId', 'appliedOps', 'visualStatus'],
    });
  });

  it('listAutoAttach возвращает активные несистемные client-facing инструменты по имени и исключает systemOnly и без класса риска', async () => {
    const { svc } = makeHarness([
      ...PLATFORM_TOOLS,
      {
        name: 'doc.unclassified',
        version: 1,
        queue: 'docs',
        riskClass: null,
        systemOnly: false,
        autoAttach: 'client-facing',
        managedByPlatform: false,
      },
      {
        name: 'sys.hidden',
        version: 1,
        queue: 'sandbox',
        riskClass: 'read',
        systemOnly: true,
        autoAttach: 'client-facing',
        managedByPlatform: true,
      },
      {
        name: 'web.fetch',
        version: 1,
        queue: 'web-fetch',
        riskClass: 'read',
        systemOnly: false,
        autoAttach: 'none',
        managedByPlatform: false,
      },
    ]);

    const attached = await svc.listAutoAttach('client-facing');
    expect(attached).toEqual([
      {
        ref: CONTEXT_LIST_TOOL_KEY,
        riskClass: 'read',
        queue: 'space',
        managedByPlatform: true,
      },
      {
        ref: CONTEXT_READ_TOOL_KEY,
        riskClass: 'read',
        queue: 'space',
        managedByPlatform: true,
      },
      {
        ref: CONTEXT_SEARCH_TOOL_KEY,
        riskClass: 'read',
        queue: 'space',
        managedByPlatform: true,
      },
      {
        ref: DOC_CREATE_TOOL_KEY,
        riskClass: 'read',
        queue: 'docs',
        managedByPlatform: true,
      },
      {
        ref: DOC_EDIT_TOOL_KEY,
        riskClass: 'read',
        queue: 'docs',
        managedByPlatform: true,
      },
      {
        ref: DOC_READ_TOOL_KEY,
        riskClass: 'read',
        queue: 'docs',
        managedByPlatform: true,
      },
      {
        ref: PAGE_CREATE_TOOL_KEY,
        riskClass: 'read',
        queue: 'system',
        managedByPlatform: true,
      },
    ]);
  });

  it('register и setRiskClass защищают doc.create@1, doc.read@1 и doc.edit@1', async () => {
    const { svc, store, policy } = makeHarness(
      PLATFORM_DOC_TOOLS.map((t) => ({ ...t, release: PLATFORM_DOC_RELEASE })),
    );

    const rereg = await svc.register(
      {
        release: 'workers-docs-1',
        tools: [
          { name: 'doc.create', version: 1, queue: 'docs', description: 'x' },
          { name: 'doc.read', version: 1, queue: 'docs', description: 'y' },
          { name: 'doc.edit', version: 1, queue: 'docs', description: 'z' },
        ],
      },
      'technical:workers',
    );
    expect(rereg).toEqual({ registered: 0, unchanged: 3 });
    for (const key of PLATFORM_DOC_TOOL_KEYS) {
      expect(store.get(key)).toMatchObject({
        queue: 'docs',
        riskClass: 'read',
        autoAttach: 'client-facing',
        managedByPlatform: true,
      });
      expect(store.get(key)?.inputSchema).toBeTruthy();
      expect(store.get(key)?.outputSchema).toBeTruthy();
    }

    await expect(
      svc.register(
        {
          release: 'workers-bad-queue',
          tools: [{ name: 'doc.edit', version: 1, queue: 'space' }],
        },
        'technical:workers',
      ),
    ).rejects.toMatchObject({ response: { code: 'tool_conflict' } });

    for (const name of ['doc.create', 'doc.read', 'doc.edit']) {
      await expect(
        svc.setRiskClass(name, 1, 'write', 'user:1'),
      ).rejects.toMatchObject({
        response: { code: 'platform_tool_immutable' },
      });
    }
    expect(policy.bump).not.toHaveBeenCalled();
  });

  it('PLATFORM_CONTEXT_TOOLS регистрируются идемпотентно на очереди space, защищены от смены очереди (409) и риска (403)', async () => {
    expect(PLATFORM_CONTEXT_RELEASE).toBe('platform:space-context@1');
    const { svc, store, policy } = makeHarness(
      PLATFORM_CONTEXT_TOOLS.map((t) => ({
        ...t,
        release: PLATFORM_CONTEXT_RELEASE,
      })),
    );

    const rereg = await svc.register(
      {
        release: 'workers-ctx-1',
        tools: [
          {
            name: 'context.search',
            version: 1,
            queue: 'space',
            description: 's',
          },
          {
            name: 'context.read',
            version: 1,
            queue: 'space',
            description: 'r',
          },
          {
            name: 'context.list',
            version: 1,
            queue: 'space',
            description: 'l',
          },
        ],
      },
      'technical:workers',
    );
    expect(rereg).toEqual({ registered: 0, unchanged: 3 });
    for (const key of PLATFORM_CONTEXT_TOOL_KEYS) {
      expect(store.get(key)).toMatchObject({
        queue: 'space',
        riskClass: 'read',
        systemOnly: false,
        autoAttach: 'client-facing',
        managedByPlatform: true,
      });
    }

    await expect(
      svc.register(
        {
          release: 'workers-bad-ctx-queue',
          tools: [{ name: 'context.search', version: 1, queue: 'docs' }],
        },
        'technical:workers',
      ),
    ).rejects.toMatchObject({ response: { code: 'tool_conflict' } });

    for (const name of ['context.search', 'context.read', 'context.list']) {
      await expect(
        svc.setRiskClass(name, 1, 'write', 'user:1'),
      ).rejects.toMatchObject({
        response: { code: 'platform_tool_immutable' },
      });
    }
    expect(policy.bump).not.toHaveBeenCalled();
  });
});
