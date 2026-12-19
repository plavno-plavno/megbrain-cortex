import {
  AGENT_EVENTS_TOPIC,
  extractEventSeq,
  parseTier1AgentEvent,
} from './event-schema';
import { ObservabilityConsumer } from './observability.consumer';
import { ObservabilityIngestService } from './observability.ingest.service';

describe('Tier-1 event schema & ObservabilityConsumer', () => {
  const baseRun = {
    schema: 1,
    id: 'agent-run-1@0190#7',
    time: '2026-12-10T10:00:00.000Z',
    tenant: 'acme',
    user: 'user:42',
    agent: { id: 'sales-report', version: 2 },
    runId: 'agent-run-1',
  };

  it('extracts seq from workflowId@runId#seq and falls back when absent', () => {
    expect(AGENT_EVENTS_TOPIC).toBe('mb.agent.events');
    expect(extractEventSeq('wf-1@run-9#0', 99)).toBe(0);
    expect(extractEventSeq('wf-1@run-9#42', 99)).toBe(42);
    expect(extractEventSeq('legacy-id-without-seq', 15)).toBe(15);
    expect(extractEventSeq('wf@run#9999999999999', 5)).toBe(5);
  });

  it('accepts extended Tier-1 events and legacy v1 events without optional fields', () => {
    const legacyStarted = parseTier1AgentEvent({
      ...baseRun,
      type: 'run.started',
    });
    expect(legacyStarted).toMatchObject({
      ok: true,
      event: { type: 'run.started', runId: 'agent-run-1' },
    });

    const extendedTurn = parseTier1AgentEvent({
      ...baseRun,
      id: 'agent-run-1@0190#8',
      type: 'turn.completed',
      kind: 'space_thread',
      spaceId: 'team:sales',
      threadId: 'thr_1',
      conversationId: 'conv_1',
      turn: 1,
      steps: 3,
      usage: { inputTokens: 120, outputTokens: 45, totalTokens: 165 },
      model: { provider: 'deepseek', id: 'deepseek-chat' },
    });
    expect(extendedTurn).toMatchObject({
      ok: true,
      event: { kind: 'space_thread', spaceId: 'team:sales' },
    });

    const toolWithArtifact = parseTier1AgentEvent({
      ...baseRun,
      id: 'agent-run-1@0190#9',
      type: 'tool.called',
      toolCallId: 'tc_1',
      tool: 'space.save_artifact',
      outcome: 'ok',
      durationMs: 25,
      artifactPath: 'artifacts/sales-report/agent-run-1/report.md',
    });
    expect(toolWithArtifact.ok).toBe(true);
  });

  it('rejects any event carrying dialog text, tool args, outputs, or unknown keys (Tier-1)', () => {
    const withPrompt = parseTier1AgentEvent({
      ...baseRun,
      type: 'run.started',
      prompt: 'secret system prompt',
    });
    expect(withPrompt).toEqual({ ok: false, code: 'forbidden_field' });

    const withArgs = parseTier1AgentEvent({
      ...baseRun,
      type: 'tool.called',
      toolCallId: 'tc_1',
      tool: 'web.fetch@1',
      outcome: 'ok',
      durationMs: 10,
      args: { url: 'https://internal' },
    });
    expect(withArgs).toEqual({ ok: false, code: 'forbidden_field' });

    const withUnknown = parseTier1AgentEvent({
      ...baseRun,
      type: 'run.started',
      extraMetadata: 'should-fail-strict',
    });
    expect(withUnknown).toEqual({ ok: false, code: 'invalid_schema' });
  });

  it('ObservabilityConsumer.ingestEvents delegates to ObservabilityIngestService and does not autostart without brokers', () => {
    const cfg = {
      getOrThrow: jest.fn(() => ({
        kafkaBrokers: [],
        observabilityConsumerAutostart: true,
      })),
    };
    const ingest = new ObservabilityIngestService({
      transaction: jest.fn(),
    } as never);
    const spy = jest
      .spyOn(ingest, 'ingestEvents')
      .mockResolvedValue({ processed: 0, duplicates: 0, rejected: 1 });
    const consumer = new ObservabilityConsumer(cfg as never, ingest);
    consumer.onModuleInit();
    return expect(consumer.ingestEvents([{ ...baseRun, prompt: 'forbidden' }]))
      .resolves.toEqual({ processed: 0, duplicates: 0, rejected: 1 })
      .then(() => {
        expect(spy).toHaveBeenCalledTimes(1);
      });
  });

  it('processBatch calls ingestBatch in chunks of 50 with intermediate resolveOffset and heartbeat', async () => {
    const cfg = {
      getOrThrow: jest.fn(() => ({
        kafkaBrokers: [],
        observabilityConsumerAutostart: false,
      })),
    };
    const callOrder: string[] = [];
    const ingest = {
      ingestBatch: jest.fn((chunk: unknown[]) => {
        callOrder.push(`ingest:${chunk.length}`);
        return Promise.resolve({
          processed: chunk.length,
          duplicates: 0,
          rejected: 0,
        });
      }),
    } as unknown as ObservabilityIngestService;

    const consumer = new ObservabilityConsumer(cfg as never, ingest);
    const messages = Array.from({ length: 120 }, (_, i) => ({
      offset: String(100 + i),
      value: Buffer.from(
        JSON.stringify({
          ...baseRun,
          id: `wf@run-1#${i}`,
          type: 'run.started',
        }),
      ),
    }));
    const resolveOffset = jest.fn((off: string) =>
      callOrder.push(`offset:${off}`),
    );
    const heartbeat = jest.fn(() => {
      callOrder.push('heartbeat');
      return Promise.resolve();
    });

    await consumer.processBatch(
      {
        batch: { messages } as never,
        resolveOffset,
        heartbeat,
        isRunning: () => true,
        isStale: () => false,
      },
      50,
    );

    expect(callOrder).toEqual([
      'ingest:50',
      'offset:149',
      'heartbeat',
      'ingest:50',
      'offset:199',
      'heartbeat',
      'ingest:20',
      'offset:219',
      'heartbeat',
    ]);
  });

  it('processBatch stops mid-batch without resolving remaining offsets when consumer becomes stale', async () => {
    const cfg = {
      getOrThrow: jest.fn(() => ({
        kafkaBrokers: [],
        observabilityConsumerAutostart: false,
      })),
    };
    let chunksProcessed = 0;
    const ingest = {
      ingestBatch: jest.fn((chunk: unknown[]) => {
        chunksProcessed += 1;
        return Promise.resolve({
          processed: chunk.length,
          duplicates: 0,
          rejected: 0,
        });
      }),
    } as unknown as ObservabilityIngestService;

    const consumer = new ObservabilityConsumer(cfg as never, ingest);
    const messages = Array.from({ length: 120 }, (_, i) => ({
      offset: String(i),
      value: Buffer.from(
        JSON.stringify({
          ...baseRun,
          id: `wf@run-1#${i}`,
          type: 'run.started',
        }),
      ),
    }));
    const resolveOffset = jest.fn();
    const heartbeat = jest.fn().mockResolvedValue(undefined);

    await consumer.processBatch(
      {
        batch: { messages } as never,
        resolveOffset,
        heartbeat,
        isRunning: () => true,
        isStale: () => chunksProcessed >= 1,
      },
      50,
    );

    expect(chunksProcessed).toBe(1);
    expect(resolveOffset).toHaveBeenCalledTimes(1);
    expect(resolveOffset).toHaveBeenCalledWith('49');
    expect(heartbeat).toHaveBeenCalledTimes(1);
  });
});
