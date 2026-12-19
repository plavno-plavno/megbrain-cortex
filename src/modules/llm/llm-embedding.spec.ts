import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import { UnprocessableEntityException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AuditService } from '@modules/audit/audit.service';
import { VaultKv } from '@modules/mailbox/vault-kv';
import { OutboxService } from '@modules/outbox/outbox.service';
import { PolicyVersionService } from '@modules/policy/policy-version.service';
import { LlmConnection } from './llm-connection.entity';
import {
  EMBEDDING_KEY,
  EMBEDDING_PRESETS,
  EMBEDDING_SECRET_PATH,
  EMBEDDING_SECRET_REF,
  LlmService,
} from './llm.service';
import { InternalLlmController, LlmAdminController } from './llm.controller';
import { SystemSetting } from './system-setting.entity';

function createFixture() {
  const settings = new Map<string, SystemSetting>();
  const connections = new Map<string, LlmConnection>();
  const vaultStore = new Map<string, Record<string, string>>();
  const audits: Array<Record<string, unknown>> = [];
  const outboxEvents: Array<Record<string, unknown>> = [];

  const settingRepo = {
    findOneBy: jest.fn(({ key }: { key: string }) =>
      Promise.resolve(settings.get(key) ?? null),
    ),
    save: jest.fn((row: SystemSetting) => {
      settings.set(row.key, row);
      return Promise.resolve(row);
    }),
    delete: jest.fn(({ key }: { key: string }) => {
      settings.delete(key);
      return Promise.resolve({});
    }),
  };

  const connRepo = {
    findOneBy: jest.fn(({ id }: { id: string }) =>
      Promise.resolve(connections.get(id) ?? null),
    ),
    existsBy: jest.fn(({ id }: { id: string }) =>
      Promise.resolve(connections.has(id)),
    ),
    find: jest.fn(() => Promise.resolve([...connections.values()])),
    save: jest.fn((row: LlmConnection) => {
      connections.set(row.id, row);
      return Promise.resolve(row);
    }),
  };

  const manager = {
    getRepository: (entity: unknown) => {
      if (entity === SystemSetting) return settingRepo;
      if (entity === LlmConnection) return connRepo;
      return settingRepo;
    },
    save: jest.fn((row: LlmConnection) => {
      connections.set(row.id, row);
      return Promise.resolve(row);
    }),
    delete: jest.fn((_entity: unknown, { id }: { id: string }) => {
      connections.delete(id);
      return Promise.resolve({});
    }),
  };

  const ds = {
    manager,
    getRepository: manager.getRepository,
    transaction: <T>(run: (m: typeof manager) => Promise<T>) => run(manager),
  };

  const vault = {
    configured: true,
    put: jest.fn((path: string, data: Record<string, string>) => {
      vaultStore.set(path, { ...data });
      return Promise.resolve();
    }),
    get: jest.fn((path: string) =>
      Promise.resolve(vaultStore.get(path) ?? null),
    ),
    remove: jest.fn((path: string) => {
      vaultStore.delete(path);
      return Promise.resolve();
    }),
  };

  const audit = {
    record: jest.fn((_m: unknown, entry: Record<string, unknown>) => {
      audits.push(entry);
      return Promise.resolve();
    }),
  };

  const outbox = {
    enqueue: jest.fn((_m: unknown, body: Record<string, unknown>) => {
      outboxEvents.push(body);
      return Promise.resolve(body);
    }),
  };

  const policy = {
    current: jest.fn(() => Promise.resolve(7)),
  };

  const service = new LlmService(
    ds as unknown as DataSource,
    vault as unknown as VaultKv,
    audit as unknown as AuditService,
    outbox as unknown as OutboxService,
    policy as unknown as PolicyVersionService,
  );

  return {
    service,
    admin: new LlmAdminController(service),
    internal: new InternalLlmController(service),
    settings,
    connections,
    vault,
    vaultStore,
    audits,
    outboxEvents,
  };
}

describe('LlmService embedding-model-settings (Tasks 2.1–2.4)', () => {
  let stubBaseUrl = '';
  let closeStub: () => Promise<void>;
  let stubDims = 1024;
  let stubStatus = 200;
  let lastAuthHeader: string | undefined;

  beforeAll(async () => {
    const srv = createServer((req: IncomingMessage, res: ServerResponse) => {
      if (req.method !== 'POST' || req.url !== '/v1/embeddings') {
        res.statusCode = 404;
        res.end();
        return;
      }
      lastAuthHeader = req.headers.authorization;
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        if (stubStatus !== 200) {
          res.statusCode = stubStatus;
          res.end(
            JSON.stringify({ error: { message: 'secret-provider-msg' } }),
          );
          return;
        }
        const vec = new Array<number>(stubDims).fill(0.25);
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ data: [{ index: 0, embedding: vec }] }));
      });
    });
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
    const addr = srv.address() as AddressInfo;
    stubBaseUrl = `http://127.0.0.1:${addr.port}/v1`;
    closeStub = () =>
      new Promise<void>((resolve, reject) =>
        srv.close((e) => (e ? reject(e) : resolve())),
      );
  });

  afterAll(async () => {
    await closeStub?.();
  });

  it('defaults to disabled (generation 0) and exposes all 6 curated presets', async () => {
    const f = createFixture();
    const view = await f.admin.embedding();
    expect(view.enabled).toBe(false);
    expect(view.generation).toBe(0);
    expect(view.hasKey).toBe(false);
    expect(view.presets.map((p) => p.id)).toEqual([
      'openai',
      'voyage',
      'cohere',
      'jina',
      'mistral',
      'openrouter',
    ]);
    expect(EMBEDDING_PRESETS).toHaveLength(6);

    const internal = await f.internal.embedding();
    expect(internal).toEqual({ enabled: false, generation: 0, batchSize: 64 });
  });

  it('supports full lifecycle: preset token-only -> batchSize update (same gen) -> model/dims change (gen bump) -> internal API without secret leak', async () => {
    const f = createFixture();

    // 1. Configure OpenAI preset with token only (auto baseUrl + default 1536 dims -> generation 1)
    const saved1 = await f.service.setEmbeddingModel(
      {
        enabled: true,
        mode: 'preset',
        preset: 'openai',
        model: 'text-embedding-3-small',
        apiKey: 'sk-live-secret-token-123',
      },
      'user:1',
    );
    expect(saved1).toMatchObject({
      enabled: true,
      mode: 'preset',
      preset: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'text-embedding-3-small',
      dimensions: 1536,
      generation: 1,
      hasKey: true,
    });
    expect(JSON.stringify(saved1)).not.toContain('sk-live-secret-token-123');
    expect(f.vaultStore.get(EMBEDDING_SECRET_PATH)).toEqual({
      apiKey: 'sk-live-secret-token-123',
    });
    const rawSetting = f.settings.get(EMBEDDING_KEY);
    expect(JSON.stringify(rawSetting)).not.toContain(
      'sk-live-secret-token-123',
    );
    expect(f.audits).toHaveLength(1);
    expect(f.audits[0]).toMatchObject({
      actor: 'user:1',
      action: 'llm.embedding_model_set',
    });
    expect(JSON.stringify(f.audits[0])).not.toContain(
      'sk-live-secret-token-123',
    );
    expect(f.outboxEvents[0]).toMatchObject({
      type: 'llm.embedding_model_changed',
      enabled: true,
      model: 'text-embedding-3-small',
      dimensions: 1536,
      generation: 1,
    });

    // 2. Update only batchSize without resending apiKey -> preserves secretRef & keeps generation = 1
    const saved2 = await f.service.setEmbeddingModel(
      {
        enabled: true,
        mode: 'preset',
        preset: 'openai',
        model: 'text-embedding-3-small',
        batchSize: 64,
      },
      'user:1',
    );
    expect(saved2.generation).toBe(1);
    expect(saved2.batchSize).toBe(64);
    expect(saved2.hasKey).toBe(true);

    // 3. Switch model to text-embedding-3-large (3072 dims) -> increments generation to 2
    const saved3 = await f.service.setEmbeddingModel(
      {
        enabled: true,
        mode: 'preset',
        preset: 'openai',
        model: 'text-embedding-3-large',
      },
      'user:1',
    );
    expect(saved3.generation).toBe(2);
    expect(saved3.dimensions).toBe(3072);
    expect(f.outboxEvents[2]).toMatchObject({
      type: 'llm.embedding_model_changed',
      model: 'text-embedding-3-large',
      dimensions: 3072,
      generation: 2,
    });

    // 4. Internal endpoint returns flat config with secretRef only (never API key value)
    const internal = await f.internal.embedding();
    expect(internal).toEqual({
      enabled: true,
      baseUrl: 'https://api.openai.com/v1',
      secretRef: EMBEDDING_SECRET_REF,
      model: 'text-embedding-3-large',
      dimensions: 3072,
      batchSize: 64,
      generation: 2,
    });
  });

  it('aligns batchSize contract bounds (1..512, default 64)', async () => {
    const f = createFixture();
    const with512 = await f.service.setEmbeddingModel(
      {
        enabled: true,
        mode: 'local',
        baseUrl: stubBaseUrl,
        model: 'BAAI/bge-m3',
        dimensions: 1024,
        batchSize: 512,
      },
      'user:1',
    );
    expect(with512.batchSize).toBe(512);
    expect((await f.internal.embedding()).batchSize).toBe(512);

    const withDefault = await f.service.setEmbeddingModel(
      {
        enabled: true,
        mode: 'local',
        baseUrl: stubBaseUrl,
        model: 'BAAI/bge-m3',
        dimensions: 1024,
      },
      'user:1',
    );
    expect(withDefault.batchSize).toBe(64);

    await expect(
      f.service.setEmbeddingModel(
        {
          enabled: true,
          mode: 'local',
          baseUrl: stubBaseUrl,
          model: 'BAAI/bge-m3',
          dimensions: 1024,
          batchSize: 513,
        },
        'user:1',
      ),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
  });

  it('supports local server without key, explicit key removal, and connection reuse + close disable', async () => {
    const f = createFixture();

    // Local without key
    const localView = await f.service.setEmbeddingModel(
      {
        enabled: true,
        mode: 'local',
        baseUrl: stubBaseUrl,
        model: 'BAAI/bge-m3',
        dimensions: 1024,
      },
      'user:1',
    );
    expect(localView).toMatchObject({
      enabled: true,
      mode: 'local',
      baseUrl: stubBaseUrl,
      hasKey: false,
      generation: 1,
    });

    // Add key then remove via apiKey: ""
    await f.service.setEmbeddingModel(
      {
        enabled: true,
        mode: 'local',
        baseUrl: stubBaseUrl,
        model: 'BAAI/bge-m3',
        dimensions: 1024,
        apiKey: 'local-tok',
      },
      'user:1',
    );
    expect(f.vaultStore.has(EMBEDDING_SECRET_PATH)).toBe(true);
    const cleared = await f.service.setEmbeddingModel(
      {
        enabled: true,
        mode: 'local',
        baseUrl: stubBaseUrl,
        model: 'BAAI/bge-m3',
        dimensions: 1024,
        apiKey: '',
      },
      'user:1',
    );
    expect(cleared.hasKey).toBe(false);
    expect(f.vaultStore.has(EMBEDDING_SECRET_PATH)).toBe(false);

    // Closed connection rejected with 422
    f.connections.set('armada', {
      id: 'armada',
      title: 'Armada',
      kind: 'openai-compatible',
      baseUrl: stubBaseUrl,
      secretRef: 'megabrain/llm/armada#apiKey',
      models: [{ id: 'bge-m3' }],
      defaultModel: 'bge-m3',
      isDefault: true,
      status: 'closed',
    } as LlmConnection);
    await expect(
      f.service.setEmbeddingModel(
        {
          enabled: true,
          mode: 'connection',
          connectionId: 'armada',
          model: 'bge-m3',
          dimensions: 1024,
        },
        'user:1',
      ),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);

    // Open connection succeeds and closing it emits enabled: false + internal disables it
    f.connections.get('armada')!.status = 'open';
    const connSaved = await f.service.setEmbeddingModel(
      {
        enabled: true,
        mode: 'connection',
        connectionId: 'armada',
        model: 'bge-m3',
        dimensions: 1024,
      },
      'user:1',
    );
    expect(connSaved.hasKey).toBe(true);
    expect(await f.internal.embedding()).toMatchObject({
      enabled: true,
      baseUrl: stubBaseUrl,
      secretRef: 'megabrain/llm/armada#apiKey',
    });

    await f.service.update('armada', { status: 'closed' }, 'user:1');
    expect(f.outboxEvents[f.outboxEvents.length - 1]).toMatchObject({
      type: 'llm.embedding_model_changed',
      enabled: false,
    });
    expect((await f.internal.embedding()).enabled).toBe(false);
  });

  it('probes 1024/1536/3072 dims, uses saved Vault key, and normalizes errors without leaking secrets', async () => {
    const f = createFixture();

    for (const dims of [1024, 1536, 3072]) {
      stubStatus = 200;
      stubDims = dims;
      lastAuthHeader = undefined;
      const res = await f.service.probeEmbedding({
        mode: 'local',
        baseUrl: stubBaseUrl,
        model: `emb-${dims}`,
      });
      expect(res.ok).toBe(true);
      expect(res.dimensions).toBe(dims);
      expect(res.latencyMs).toBeGreaterThanOrEqual(0);
      expect(lastAuthHeader).toBeUndefined();
    }

    // Saved Vault key is used when probe omits apiKey
    await f.vault.put(EMBEDDING_SECRET_PATH, { apiKey: 'saved-vault-secret' });
    f.settings.set(EMBEDDING_KEY, {
      key: EMBEDDING_KEY,
      value: {
        enabled: true,
        mode: 'local',
        baseUrl: stubBaseUrl,
        model: 'bge-m3',
        dimensions: 1024,
        batchSize: 32,
        secretRef: EMBEDDING_SECRET_REF,
        generation: 1,
      },
    } as unknown as SystemSetting);
    stubStatus = 200;
    stubDims = 1024;
    await f.service.probeEmbedding({
      mode: 'local',
      baseUrl: stubBaseUrl,
      model: 'bge-m3',
    });
    expect(lastAuthHeader).toBe('Bearer saved-vault-secret');

    // Unsupported dimensions (< 64 or > 4000) -> unsupported_dimensions
    stubDims = 32;
    const tooSmall = await f.service.probeEmbedding({
      mode: 'local',
      baseUrl: stubBaseUrl,
      model: 'tiny',
    });
    expect(tooSmall).toMatchObject({
      ok: false,
      error: 'unsupported_dimensions',
    });

    // Unauthorized 401 -> normalized without leaking body or token
    stubStatus = 401;
    const unauth = await f.service.probeEmbedding({
      mode: 'local',
      baseUrl: stubBaseUrl,
      model: 'bge-m3',
      apiKey: 'bad-secret-key',
    });
    expect(unauth).toMatchObject({ ok: false, error: 'unauthorized' });
    expect(JSON.stringify(unauth)).not.toContain('bad-secret-key');
    expect(JSON.stringify(unauth)).not.toContain('secret-provider-msg');
  });
});
