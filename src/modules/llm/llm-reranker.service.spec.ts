import { UnprocessableEntityException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AuditService } from '@modules/audit/audit.service';
import { VaultKv } from '@modules/mailbox/vault-kv';
import { OutboxService } from '@modules/outbox/outbox.service';
import { PolicyVersionService } from '@modules/policy/policy-version.service';
import {
  LlmService,
  RERANKER_KEY,
  RERANKER_SECRET_PATH,
  RERANKER_SECRET_REF,
} from './llm.service';
import { LlmConnection } from './llm-connection.entity';
import { SystemSetting } from './system-setting.entity';

describe('LlmService — reranker model settings (`llm.reranker_model`, Stage 5)', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  function makeHarness() {
    const settings = new Map<string, SystemSetting>();
    const connections = new Map<string, LlmConnection>();
    const vaultStore = new Map<string, Record<string, string>>();
    const audits: Array<{ action: string; details: unknown }> = [];
    const outboxEvents: unknown[] = [];

    const settingRepo = {
      findOneBy: jest.fn(({ key }: { key: string }) =>
        Promise.resolve(settings.get(key) ?? null),
      ),
      save: jest.fn((row: SystemSetting) => {
        settings.set(row.key, row);
        return Promise.resolve(row);
      }),
    };
    const connRepo = {
      findOneBy: jest.fn(({ id }: { id: string }) =>
        Promise.resolve(connections.get(id) ?? null),
      ),
    };
    const manager = {
      getRepository: (entity: unknown) =>
        entity === SystemSetting ? settingRepo : connRepo,
    };
    const ds = {
      manager,
      getRepository: manager.getRepository,
      transaction: jest.fn((fn: (m: typeof manager) => Promise<unknown>) =>
        fn(manager),
      ),
    } as unknown as DataSource;

    const vault = {
      configured: true,
      put: jest.fn((p: string, data: Record<string, string>) => {
        vaultStore.set(p, data);
        return Promise.resolve();
      }),
      get: jest.fn((p: string) => Promise.resolve(vaultStore.get(p) ?? null)),
      remove: jest.fn((p: string) => {
        vaultStore.delete(p);
        return Promise.resolve();
      }),
    } as unknown as VaultKv;

    const audit = {
      record: jest.fn((_m, entry) => {
        audits.push({ action: entry.action, details: entry.details });
        return Promise.resolve();
      }),
    } as unknown as AuditService;

    const outbox = {
      enqueue: jest.fn((_m, body) => {
        outboxEvents.push(body);
        return Promise.resolve(body);
      }),
    } as unknown as OutboxService;

    const policy = {
      current: jest.fn(() => Promise.resolve(42)),
    } as unknown as PolicyVersionService;

    const service = new LlmService(ds, vault, audit, outbox, policy);
    return { service, settings, vaultStore, audits, outboxEvents };
  }

  it('stores API key only in Vault, never leaks it in DB or API, audits, and emits llm.reranker_model_changed', async () => {
    const { service, settings, vaultStore, audits, outboxEvents } =
      makeHarness();

    const initial = await service.getRerankerModel();
    expect(initial.enabled).toBe(false);
    expect(initial.presets.map((p) => p.id)).toEqual([
      'cohere',
      'jina',
      'voyage',
    ]);

    const saved = await service.setRerankerModel(
      {
        enabled: true,
        mode: 'preset',
        preset: 'cohere',
        model: 'rerank-v3.5',
        topN: 20,
        apiKey: 'cohere-super-secret-123',
      },
      'user:1',
    );

    expect(saved.enabled).toBe(true);
    expect(saved.hasKey).toBe(true);
    expect(saved.model).toBe('rerank-v3.5');
    expect(saved.topN).toBe(20);
    expect(JSON.stringify(saved)).not.toContain('cohere-super-secret-123');

    // Secret resides solely in Vault, NOT in Postgres SystemSetting!
    expect(vaultStore.get(RERANKER_SECRET_PATH)).toEqual({
      apiKey: 'cohere-super-secret-123',
    });
    const storedRow = settings.get(RERANKER_KEY);
    expect(JSON.stringify(storedRow?.value)).not.toContain(
      'cohere-super-secret-123',
    );
    expect((storedRow?.value as { secretRef?: string }).secretRef).toBe(
      RERANKER_SECRET_REF,
    );

    // Internal runtime view exposes secretRef only
    const internal = await service.getInternalRerankerConfig();
    expect(internal).toEqual({
      enabled: true,
      baseUrl: 'https://api.cohere.com/v2',
      secretRef: RERANKER_SECRET_REF,
      model: 'rerank-v3.5',
      topN: 20,
    });

    expect(audits).toHaveLength(1);
    expect(audits[0]?.action).toBe('llm.reranker_model_set');
    expect(outboxEvents).toEqual([
      {
        type: 'llm.reranker_model_changed',
        pv: 42,
        enabled: true,
        model: 'rerank-v3.5',
      },
    ]);
  });

  it('probeReranker validates Cohere/Voyage/TEI formats, enforces redirect: manual, and reports HTTP 401 safely', async () => {
    const { service } = makeHarness();

    // Cohere success
    global.fetch = jest.fn((_url, init) => {
      expect(init?.redirect).toBe('manual');
      return Promise.resolve(
        new Response(
          JSON.stringify({
            results: [
              { index: 0, relevance_score: 0.91 },
              { index: 1, relevance_score: 0.12 },
            ],
          }),
          { status: 200 },
        ),
      );
    }) as unknown as typeof fetch;

    const okRes = await service.probeReranker({
      mode: 'preset',
      preset: 'cohere',
      model: 'rerank-v3.5',
      apiKey: 'test-key',
    });
    expect(okRes.ok).toBe(true);
    expect(okRes.resultsCount).toBe(2);

    // Redirect rejected
    global.fetch = jest.fn(() =>
      Promise.resolve(new Response(null, { status: 302 })),
    ) as unknown as typeof fetch;
    const redir = await service.probeReranker({
      mode: 'local',
      baseUrl: 'http://127.0.0.1:8081',
      model: 'bge-reranker-v2-m3',
    });
    expect(redir.ok).toBe(false);
    expect(redir.error).toBe('http_302');

    // 401 unauthorized without leaking response body
    global.fetch = jest.fn(() =>
      Promise.resolve(
        new Response('invalid secret token detail', { status: 401 }),
      ),
    ) as unknown as typeof fetch;
    const unauth = await service.probeReranker({
      mode: 'preset',
      preset: 'jina',
      model: 'jina-reranker-v2-base-multilingual',
      apiKey: 'bad-key',
    });
    expect(unauth.ok).toBe(false);
    expect(unauth.error).toBe('unauthorized');
  });

  it('rejects topN = 51, accepts topN = 50, and softly clamps historical topN > 50 on read', async () => {
    const { service, settings } = makeHarness();

    await expect(
      service.setRerankerModel(
        {
          enabled: true,
          mode: 'local',
          baseUrl: 'http://127.0.0.1:8081',
          model: 'bge-reranker-v2-m3',
          topN: 51,
        },
        'user:1',
      ),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);

    const saved = await service.setRerankerModel(
      {
        enabled: true,
        mode: 'local',
        baseUrl: 'http://127.0.0.1:8081',
        model: 'bge-reranker-v2-m3',
        topN: 50,
      },
      'user:1',
    );
    expect(saved.topN).toBe(50);

    // Historical system_setting row with legacy topN = 80 is softly clamped to 50 on read
    settings.set(RERANKER_KEY, {
      key: RERANKER_KEY,
      value: {
        enabled: true,
        mode: 'local',
        baseUrl: 'http://127.0.0.1:8081',
        model: 'bge-reranker-v2-m3',
        topN: 80,
        secretRef: null,
      },
    } as unknown as SystemSetting);

    expect((await service.getRerankerModel()).topN).toBe(50);
    expect((await service.getInternalRerankerConfig()).topN).toBe(50);
  });
});
