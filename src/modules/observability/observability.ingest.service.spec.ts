import type { DataSource, EntityManager } from 'typeorm';
import {
  DEFAULT_INGEST_CHUNK_SIZE,
  ObservabilityIngestService,
} from './observability.ingest.service';

describe('ObservabilityIngestService.ingestBatch', () => {
  function makeRunEvent(
    seq: number,
    runId: string,
    type: 'run.started' | 'turn.completed' | 'tool.called' | 'run.completed',
    extra: Record<string, unknown> = {},
  ) {
    const base = {
      schema: 1,
      id: `wf@${runId}#${seq}`,
      time: '2026-12-17T10:00:00.000Z',
      tenant: 'acme',
      user: 'user:42',
      agent: { id: 'sales-report', version: 2 },
      runId,
      ...extra,
    };
    if (type === 'run.started') {
      return { ...base, type };
    }
    if (type === 'turn.completed') {
      return {
        ...base,
        type,
        turn: seq,
        steps: seq,
        usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120 },
        model: { provider: 'deepseek', id: 'deepseek-chat' },
      };
    }
    if (type === 'tool.called') {
      return {
        ...base,
        type,
        toolCallId: `tc_${seq}`,
        tool: 'web.fetch@1',
        outcome: 'ok',
        durationMs: 15,
      };
    }
    return {
      ...base,
      type,
      status: 'completed',
      durationMs: 500,
      usage: { inputTokens: 999, outputTokens: 999, totalTokens: 1998 },
      model: { provider: 'deepseek', id: 'deepseek-chat' },
    };
  }

  it('processes 120 events in <= 3 transactions (chunkSize=50), folds duplicate run_ids & usage_daily keys, and reports accurate counts', async () => {
    const seenEventIds = new Set<string>(['wf@run-dup-db#0']);
    const runUpsertPayloads: string[][] = [];
    const usageUpsertPayloads: Array<{
      runs: number[];
      turns: number[];
      toolCalls: number[];
      totalTokens: number[];
    }> = [];
    const chunkCallbacks: number[] = [];

    const m = {
      query: jest.fn((sql: string, params?: unknown[]) => {
        if (sql.includes('INSERT INTO "agent_run_event"')) {
          expect(sql).toContain('FROM unnest(');
          const ids = params?.[0] as string[];
          const inserted: { event_id: string }[] = [];
          for (const id of ids) {
            if (!seenEventIds.has(id)) {
              seenEventIds.add(id);
              inserted.push({ event_id: id });
            }
          }
          return Promise.resolve(inserted);
        }
        if (sql.includes('FROM "user"')) {
          return Promise.resolve([{ id: 42, departmentId: 10 }]);
        }
        if (sql.includes('FROM "run_grant"')) {
          return Promise.resolve([]);
        }
        if (sql.includes('FROM "agent_run"')) {
          return Promise.resolve([]);
        }
        if (
          sql.includes('FROM "agent_run_event"') &&
          sql.includes('turn.completed')
        ) {
          return Promise.resolve([]);
        }
        if (sql.includes('INSERT INTO "agent_run"')) {
          const runIds = params?.[0] as string[];
          // CRITICAL Postgres UNNEST invariant: every run_id in a single UNNEST MUST be unique!
          expect(new Set(runIds).size).toBe(runIds.length);
          runUpsertPayloads.push(runIds);
          return Promise.resolve([]);
        }
        if (sql.includes('INSERT INTO "usage_daily"')) {
          const days = params?.[0] as string[];
          const tenants = params?.[1] as string[];
          const users = params?.[2] as string[];
          const agents = params?.[3] as string[];
          const models = params?.[4] as string[];
          const spaces = params?.[5] as string[];
          const compositeKeys = days.map(
            (d, i) =>
              `${d}|${tenants[i]}|${users[i]}|${agents[i]}|${models[i]}|${spaces[i]}`,
          );
          // CRITICAL Postgres UNNEST invariant: every usage_daily PK in a single UNNEST MUST be unique!
          expect(new Set(compositeKeys).size).toBe(compositeKeys.length);
          usageUpsertPayloads.push({
            runs: params?.[9] as number[],
            turns: params?.[10] as number[],
            toolCalls: params?.[11] as number[],
            totalTokens: params?.[15] as number[],
          });
          return Promise.resolve([]);
        }
        return Promise.resolve([]);
      }),
    } as unknown as EntityManager;

    const transaction = jest.fn(
      async <T>(fn: (em: EntityManager) => Promise<T>) => fn(m),
    );
    const ds = { transaction } as unknown as DataSource;
    const svc = new ObservabilityIngestService(ds);

    expect(DEFAULT_INGEST_CHUNK_SIZE).toBe(50);

    // Build 120 raw events:
    // - 115 unique valid events across 30 runs (multiple events per run in the same chunk!)
    // - 2 duplicate events (1 already in DB, 1 repeated inside the same chunk)
    // - 3 rejected events (forbidden field / invalid schema)
    const raw: unknown[] = [];
    raw.push(makeRunEvent(0, 'run-dup-db', 'run.started')); // DB duplicate
    raw.push({ ...makeRunEvent(1, 'run-bad', 'run.started'), prompt: 'leak' }); // rejected (Tier-1 privacy!)
    raw.push({ invalid: true }); // rejected
    raw.push(null); // rejected

    // Same-run sequence inside chunk 0: run.started + 2x turn.completed + tool.called + run.completed
    raw.push(
      makeRunEvent(0, 'run-folded', 'run.started', {
        model: { provider: 'deepseek', id: 'deepseek-chat' },
      }),
    );
    raw.push(makeRunEvent(1, 'run-folded', 'turn.completed'));
    raw.push(makeRunEvent(2, 'run-folded', 'turn.completed'));
    raw.push(makeRunEvent(3, 'run-folded', 'tool.called'));
    raw.push(makeRunEvent(4, 'run-folded', 'run.completed'));
    raw.push(makeRunEvent(1, 'run-folded', 'turn.completed')); // In-chunk duplicate

    let seq = 10;
    while (raw.length < 120) {
      const rId = `run-${Math.floor(seq / 4)}`;
      raw.push(
        makeRunEvent(
          seq,
          rId,
          seq % 2 === 0 ? 'turn.completed' : 'tool.called',
        ),
      );
      seq += 1;
    }
    expect(raw).toHaveLength(120);

    const res = await svc.ingestBatch(raw, {
      chunkSize: 50,
      onChunkDone: (idx) => {
        chunkCallbacks.push(idx);
      },
    });

    expect(res).toEqual({
      processed: 115,
      duplicates: 2,
      rejected: 3,
    });
    // 120 events / 50 = exactly 3 chunk transactions!
    expect(transaction).toHaveBeenCalledTimes(3);
    expect(chunkCallbacks).toEqual([49, 99, 119]);
    expect(runUpsertPayloads).toHaveLength(3);
    expect(usageUpsertPayloads).toHaveLength(3);

    // Verify run-folded did NOT double-count run.completed fallback usage because turn.completed was in the same chunk!
    const runFoldedUpsertCall = (m.query as jest.Mock).mock.calls.find(
      ([sql, params]) =>
        String(sql).includes('INSERT INTO "agent_run"') &&
        (params?.[0] as string[]).includes('run-folded'),
    );
    expect(runFoldedUpsertCall).toBeDefined();
    const rfIdx = (runFoldedUpsertCall![1][0] as string[]).indexOf(
      'run-folded',
    );
    // 2x turn.completed = 240 totalTokens (NOT +1998 from run.completed fallback)
    expect(runFoldedUpsertCall![1][20][rfIdx]).toBe(240);
    expect(runFoldedUpsertCall![1][14][rfIdx]).toBe('completed');
  });
});
