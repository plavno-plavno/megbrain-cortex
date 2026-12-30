import {
  APPROVAL_POLICIES,
  type AgentSpec,
  type ApprovalPolicy,
} from '@megabrain/contracts';
import type { RiskClass } from '@megabrain/contracts/cortex';
import {
  approvalWeakened,
  jobWithinGrants,
  raisesRisk,
  riskDelta,
} from './risk';
import {
  mentions,
  sectionOf,
  shortToolName,
  suggestAgentId,
  AGENT_ID,
} from './sections';
import { agentBlobRefs, blobKey, MemoryBlobStore } from './blob-store';

const spec = (over: Partial<AgentSpec> = {}): AgentSpec => ({
  id: 'payments-recon',
  version: 3,
  owner: { tenant: 'acme', createdBy: 'user:1' },
  model: { provider: 'deepseek', id: 'deepseek-chat' },
  instructions: 'blob://agents/acme/payments-recon/3/instructions.md',
  skills: [],
  tools: [{ ref: 'mcp:invoices', allow: ['invoices.search'] }],
  subagents: [],
  capabilities: { canCreateWatch: false, canRunAgents: [] },
  limits: { maxSteps: 200, maxTokens: 1_000_000, timeout: '30m' },
  ...over,
});
const CLASSES: Record<string, RiskClass> = {
  'mcp:invoices/invoices.search': 'read',
  'mcp:invoices/payments.apply': 'write',
  'mcp:mail/mail.send': 'external',
  'mcp:invoices/invoices.void': 'irreversible',
  'doc.parse@2': 'read',
};
const classOf = (k: string) => CLASSES[k] ?? null;
const side = (s: AgentSpec, run: string[] = ['accountant']) => ({
  spec: s,
  run,
});
const withApply = (approval?: ApprovalPolicy) =>
  spec({
    tools: [
      {
        ref: 'mcp:invoices',
        allow: [
          'invoices.search',
          approval ? { name: 'payments.apply', approval } : 'payments.apply',
        ],
      },
    ],
  });

describe('Job executor publication', () => {
  const job = (approval: ApprovalPolicy = 'always') =>
    side({
      ...withApply(approval),
      capabilities: { canCreateWatch: true, canRunAgents: [] },
    });
  const grants = [
    'agent:run:payments-recon',
    'connection:use:invoices:invoices.search',
    'connection:use:invoices:payments.apply',
  ];
  const allowed = (
    next = job(),
    permissions = grants,
    lookup: (k: string) => RiskClass | null = classOf,
  ) =>
    jobWithinGrants(
      next,
      ['accountant'],
      riskDelta(null, next, lookup),
      permissions,
      lookup,
    );
  it('checks every grant, including reads', () => {
    expect(allowed()).toBe(true);
    for (const grant of grants)
      expect(
        allowed(
          job(),
          grants.filter((x) => x !== grant),
        ),
      ).toBe(false);
  });
  it('does not waive confirmation, external, irreversible or unknown tool review', () => {
    expect(allowed(job('never'))).toBe(false);
    for (const risk of ['external', 'irreversible', null] as const)
      expect(allowed(job(), grants, () => risk)).toBe(false);
  });
  it('does not cover increasing the token budget', () => {
    const next = job();
    const before = side({
      ...next.spec,
      limits: { ...next.spec.limits, maxTokens: 100000 },
    });
    expect(
      jobWithinGrants(
        next,
        before.run,
        riskDelta(before, next, classOf),
        grants,
        classOf,
      ),
    ).toBe(false);
  });
});

describe('«Стало опаснее» (riskDelta)', () => {
  it('новый инструмент записи, внешнего и необратимого класса — опаснее; чтения — нет', () => {
    const next = spec({
      tools: [
        {
          ref: 'mcp:invoices',
          allow: ['invoices.search', 'payments.apply', 'invoices.void'],
        },
        { ref: 'mcp:mail', allow: ['mail.send'] },
        { ref: 'registry:doc.parse@2' },
      ],
    });
    const r = riskDelta(side(spec()), side(next), classOf);
    expect(r.map((x) => [x.code, x.tool])).toEqual([
      ['tool_added', 'mcp:invoices/payments.apply'],
      ['tool_added', 'mcp:invoices/invoices.void'],
      ['tool_added', 'mcp:mail/mail.send'],
    ]);
    expect(raisesRisk(r)).toBe(true);
  });

  it('новый инструмент без класса — опаснее', () => {
    const r = riskDelta(
      side(spec()),
      side(spec({ tools: [{ ref: 'mcp:x', allow: ['y'] }] })),
      classOf,
    );
    expect(r).toEqual([
      expect.objectContaining({
        code: 'tool_added',
        tool: 'mcp:x/y',
        to: null,
      }),
    ]);
  });

  // All 25 policy pairs: weakening is strictly transitioning to a less strict one.
  const order: Record<ApprovalPolicy, number> = {
    never: 0,
    steered: 1,
    auto: 1,
    once: 2,
    always: 3,
  };
  const pairs = APPROVAL_POLICIES.flatMap((a) =>
    APPROVAL_POLICIES.map((b) => [a, b] as const),
  );
  it('таблица из 25 пар политик', () => expect(pairs).toHaveLength(25));
  it.each(pairs)('%s → %s', (from, to) => {
    const weaker = order[to] < order[from];
    expect(approvalWeakened(from, to)).toBe(weaker);
    const r = riskDelta(side(withApply(from)), side(withApply(to)), classOf);
    expect(r.map((x) => x.code)).toEqual(weaker ? ['approval_weakened'] : []);
  });

  it('always → never — ослабление (сценарий «Ослабленное согласование»)', () => {
    expect(
      riskDelta(
        side(withApply('always')),
        side(withApply('never')),
        classOf,
      )[0],
    ).toMatchObject({
      code: 'approval_weakened',
      from: 'always',
      to: 'never',
    });
  });

  it('поднятые лимиты и время — опаснее, опущенные — нет', () => {
    const up = spec({
      limits: { maxSteps: 300, maxTokens: 2_000_000, timeout: '1h' },
    });
    expect(
      riskDelta(side(spec()), side(up), classOf).map((x) => x.path),
    ).toEqual(['limits.maxSteps', 'limits.maxTokens', 'limits.timeout']);
    const down = spec({
      limits: { maxSteps: 100, maxTokens: 10, timeout: '5m' },
    });
    expect(riskDelta(side(spec()), side(down), classOf)).toEqual([]);
  });

  it('новая роль запуска — расширенный доступ; убранная — нет', () => {
    expect(
      riskDelta(side(spec(), ['a']), side(spec(), ['a', 'b']), classOf),
    ).toEqual([expect.objectContaining({ code: 'access_widened', to: ['b'] })]);
    expect(
      riskDelta(side(spec(), ['a', 'b']), side(spec(), ['a']), classOf),
    ).toEqual([]);
  });

  it('смена модели — для сведения, риск не повышает', () => {
    const r = riskDelta(
      side(spec()),
      side(spec({ model: { provider: 'deepseek', id: 'deepseek-reasoner' } })),
      classOf,
    );
    expect(r).toEqual([
      expect.objectContaining({ code: 'model_changed', raises: false }),
    ]);
    expect(raisesRisk(r)).toBe(false);
  });

  it('правка только инструкций — пусто', () => {
    const next = spec({
      instructions: 'blob://agents/acme/payments-recon/4/instructions.md',
      version: 4,
    });
    expect(riskDelta(side(spec()), side(next), classOf)).toEqual([]);
  });

  it('первая версия: опасны инструменты выше чтения, лимиты и доступ не сравниваются', () => {
    const next = withApply();
    expect(
      riskDelta(null, side(next, ['employee']), classOf).map((x) => x.code),
    ).toEqual(['tool_added']);
  });

  it('автоподключаемые платформенные инструменты (page.create@1, doc.create@1, doc.read@1, doc.edit@1 и переданные динамически) не попадают в «Стало опаснее»', () => {
    const withPlatformTools = spec({
      tools: [
        { ref: 'mcp:invoices', allow: ['invoices.search'] },
        { ref: 'registry:page.create@1' },
        { ref: 'registry:doc.create@1' },
        { ref: 'registry:doc.read@1' },
        { ref: 'registry:doc.edit@1' },
      ],
    });
    // Even if classOf returns null (unknown) for platform keys, riskDelta skips them.
    expect(riskDelta(side(spec()), side(withPlatformTools), classOf)).toEqual(
      [],
    );
    expect(riskDelta(null, side(withPlatformTools), classOf)).toEqual([]);

    // Dynamic lockedPlatformTools set passed from ToolsService.listAutoAttach is also honored.
    const withFuturePlatform = spec({
      tools: [
        { ref: 'mcp:invoices', allow: ['invoices.search'] },
        { ref: 'registry:slides.create@1' },
      ],
    });
    expect(
      riskDelta(
        side(spec()),
        side(withFuturePlatform),
        classOf,
        new Set(['slides.create@1']),
      ),
    ).toEqual([]);
  });
});

describe('разделы, упоминания, идентификатор', () => {
  it.each([
    ['tools', 'tools'],
    ['tools.0.allow.1', 'tools'],
    ['limits.maxTokens', 'limits'],
    ['model.id', 'model'],
    ['instructions', 'instructions'],
    ['skills.0.name', 'instructions'],
    ['access.run', 'access'],
    ['starters', 'starters'],
    ['title', 'basics'],
    ['owner.createdBy', 'basics'],
    ['id', 'basics'],
  ])('%s → %s', (path, section) => expect(sectionOf(path)).toBe(section));

  it('упоминания /инструмент; пути и адреса не считаются', () => {
    expect(
      mentions(
        '/mail.read, затем (/doc.parse) и «/payments.apply», но не a/b.c и не http://x/y',
      ),
    ).toEqual(['mail.read', 'doc.parse', 'payments.apply']);
  });

  it('короткое имя инструмента', () => {
    expect(shortToolName('mcp:invoices/payments.apply')).toBe('payments.apply');
    expect(shortToolName('doc.parse@2')).toBe('doc.parse');
    expect(shortToolName('registry:doc.parse@2')).toBe('doc.parse');
  });

  it.each([
    ['Сверка платежей', 'sverka-platezhey'],
    ['Payments Recon', 'payments-recon'],
    ['Отчёт CFO — ежедневный', 'otchet-cfo-ezhednevnyy'],
    ['  ', 'agent'],
    ['Café №1', 'cafe-1'],
    ['Щука и ёж', 'shchuka-i-ezh'],
  ])('«%s» → %s', (title, id) => {
    expect(suggestAgentId(title)).toBe(id);
    expect(AGENT_ID.test(suggestAgentId(title))).toBe(true);
  });

  it('длинное название обрезается до 60 символов без «-» в конце', () => {
    const id = suggestAgentId('очень '.repeat(30));
    expect(id.length).toBeLessThanOrEqual(60);
    expect(id.endsWith('-')).toBe(false);
  });
});

describe('ссылки на тексты версии', () => {
  it('номер версии в ключе: тексты прежних версий не перезаписываются', async () => {
    const r3 = agentBlobRefs('acme', 'payments-recon', 3);
    const r4 = agentBlobRefs('acme', 'payments-recon', 4);
    expect(r3.instructions).toBe(
      'blob://agents/acme/payments-recon/3/instructions.md',
    );
    expect(r4.skill('matching-rules')).toBe(
      'blob://agents/acme/payments-recon/4/skills/matching-rules.md',
    );
    expect(blobKey(r3.instructions)).toBe(
      'agents/acme/payments-recon/3/instructions.md',
    );
    const store = new MemoryBlobStore();
    await store.putText(r3.instructions, 'v3');
    await store.putText(r4.instructions, 'v4');
    await expect(store.getText(r3.instructions)).resolves.toBe('v3');
  });
});

describe('«Стало опаснее»: возможности', () => {
  it('Наблюдения и новые запускаемые агенты — опаснее; снятие — нет', () => {
    const on = spec({
      capabilities: { canCreateWatch: true, canRunAgents: ['sales-report'] },
    });
    expect(
      riskDelta(side(spec()), side(on), classOf).map((x) => [x.code, x.path]),
    ).toEqual([
      ['capability_added', 'capabilities.canCreateWatch'],
      ['capability_added', 'capabilities.canRunAgents'],
    ]);
    expect(riskDelta(side(on), side(spec()), classOf)).toEqual([]);
    expect(sectionOf('capabilities.canRunAgents')).toBe('tools');
  });
});
