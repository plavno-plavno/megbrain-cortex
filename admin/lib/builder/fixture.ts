import type { BuilderForm, Policy, Risk } from "./model";

/**
 * Builder mockup fixture: "Payment Reconciliation" agent (builder concept, sections 3–8).
 * Static data only — the mockup makes no server requests.
 */

export interface CatalogTool {
  /** Full tool key, as used in the form. */
  key: string;
  /** Risk class; without a class, the tool is visible but cannot be selected. */
  risk: Risk | null;
  note?: string;
  /** Platform auto-attached tool: displayed checked and locked in the builder. */
  locked?: boolean;
  autoAttach?: "none" | "client-facing";
}
export interface CatalogGroup {
  /** `mcp:{connection}` or `registry`. */
  ref: string;
  title: string;
  subtitle?: string;
  tools: CatalogTool[];
}

export type Trigger = { kind: "mail"; mailbox: string; from: string; subjectContains: string; attachments: string[]; task: string } | { kind: "schedule"; cron: string; human: string; timezone: string; task: string };

export interface ApprovalRule {
  tool: string;
  when: string;
  then: { approval: Policy; approver: string } | { skip: string };
}
export interface Approvals {
  byRisk: Record<Risk, Policy | "forbidden">;
  rules: ApprovalRule[];
  timeout: string;
  onTimeout: string;
}

export interface Constraint {
  tool: string;
  arg: string;
  values: string[];
}

export interface RunRecord {
  at: string;
  trigger: "mail" | "schedule" | "chat";
  title: string;
  outcome: string;
  tone: "ok" | "warn" | "bad";
  version: number;
}

export interface TraceStep {
  tool: string;
  risk: Risk | null;
  count?: number;
  state: "done" | "dry" | "waiting" | "handoff";
  time?: string;
  note?: string;
}

export interface VersionRecord {
  version: number;
  at: string;
  by: string;
  note: string;
}

export interface MockAgent {
  form: BuilderForm;
  /** Active version — used for the "Diff" tab. */
  current: { version: number; form: BuilderForm };
  versions: VersionRecord[];
  catalog: CatalogGroup[];
  models: { provider: string; id: string; label: string; hint: string }[];
  roles: { id: string; label: string }[];
  triggers: Trigger[];
  runAs: { account: string; role: string };
  approvals: Approvals;
  constraints: Constraint[];
  maxWrites: number;
  access: { edit: string[]; publish: string[] };
  visibility: "personal" | "department" | "company";
  journal: RunRecord[];
  trace: { title: string; steps: TraceStep[]; summary: string };
  savedAt: string;
}

const INSTRUCTIONS_V2 = `# Сверка платежей

Ты разносишь дневную сверку банка по инвойсам в «Учёте счетов» и готовишь отчёт о дневном обороте.

## Сверка
1. Найди письмо банка через /mail.search и прочитай вложение через /mail.read.
2. Разбери файл сверки через /doc.parse.
3. Для каждого платежа найди открытый инвойс через /invoices.search по правилам навыка «Правила сопоставления».
4. Разнеси однозначно сопоставленные платежи через /payments.apply.
5. Нераспознанные платежи не разноси — перечисли их в итоге.

## Отчёт
Собери оборот за день и отправь его финансовому директору через /mail.send.
`;

const INSTRUCTIONS = `# Сверка платежей

Ты разносишь дневную сверку банка по инвойсам в «Учёте счетов» и готовишь отчёт о дневном обороте.

## Сверка
1. Найди письмо банка через /mail.search и прочитай вложение через /mail.read.
2. Разбери файл сверки через /doc.parse.
3. Для каждого платежа найди открытый инвойс через /invoices.search по правилам навыка «Правила сопоставления».
4. Разнеси однозначно сопоставленные платежи через /payments.apply.
5. Нераспознанные платежи не разноси: отправь их список бухгалтеру через /mail.send одним письмом.

## Отчёт
Собери оборот за день: число платежей, сумма, крупнейшие плательщики.
Сохрани отчёт файлом через /space.save_artifact и отправь его финансовому директору через /mail.send.
Не отправляй отчёт никому, кроме финансового директора.
`;

const MATCHING = `# Правила сопоставления

Платёж разносится на инвойс, если выполнено одно из условий:

- номер инвойса найден в назначении платежа и сумма совпадает до копейки;
- сумма совпадает, плательщик совпадает, и у плательщика ровно один открытый инвойс.

Во всех остальных случаях платёж нераспознан. Частичную оплату не разноси.
`;

const base: BuilderForm = {
  id: "payments-recon",
  title: "Сверка платежей",
  description: "Разносит дневную сверку банка по инвойсам и отправляет отчёт об обороте финансовому директору.",
  owner: "user:anna.petrova",
  instructions: INSTRUCTIONS,
  skills: [{ name: "matching-rules", description: "Правила сопоставления платежа с инвойсом", text: MATCHING }],
  model: { provider: "deepseek", id: "deepseek-chat", reasoning: "medium" },
  tools: [
    { key: "mcp:mail-payments/mail.search", approval: "never" },
    { key: "mcp:mail-payments/mail.read", approval: "never" },
    { key: "mcp:mail-payments/mail.send", approval: "never" },
    { key: "mcp:invoices/invoices.search", approval: "never" },
    { key: "mcp:invoices/payments.apply", approval: "never" },
    { key: "registry:doc.parse@2", approval: "never" },
    { key: "registry:space.save_artifact@1", approval: "never" },
  ],
  limits: { maxSteps: 300, maxTokens: 3_000_000, timeout: "30m" },
  capabilities: { canCreateWatch: false, canRunAgents: [] },
  access: { run: ["accountant", "finance-director"] },
  starters: ["Разнеси сверку из последнего письма", "Покажи нераспознанные платежи за неделю"],
};

export const PAYMENTS_RECON: MockAgent = {
  form: base,
  current: {
    version: 2,
    form: {
      ...base,
      instructions: INSTRUCTIONS_V2,
      tools: base.tools.filter((t) => t.key !== "registry:space.save_artifact@1"),
      limits: { ...base.limits, maxSteps: 200 },
      starters: ["Разнеси сверку из последнего письма"],
    },
  },
  versions: [
    { version: 2, at: "2026-12-01T11:20:00Z", by: "user:anna.petrova", note: "Отчёт финдиректору по будням" },
    { version: 1, at: "2026-11-24T09:05:00Z", by: "user:anna.petrova", note: "Первая версия: только сверка" },
  ],
  catalog: [
    {
      ref: "mcp:mail-payments",
      title: "Почта",
      subtitle: "payments@company",
      tools: [
        { key: "mcp:mail-payments/mail.search", risk: "read" },
        { key: "mcp:mail-payments/mail.read", risk: "read", note: "письмо и вложения" },
        { key: "mcp:mail-payments/mail.send", risk: "external" },
        { key: "mcp:mail-payments/mail.delete", risk: "irreversible" },
      ],
    },
    {
      ref: "mcp:invoices",
      title: "Учёт счетов",
      subtitle: "invoices.company.local",
      tools: [
        { key: "mcp:invoices/invoices.search", risk: "read" },
        { key: "mcp:invoices/payments.apply", risk: "write" },
        { key: "mcp:invoices/invoices.void", risk: "irreversible" },
      ],
    },
    {
      ref: "registry",
      title: "Встроенные",
      tools: [
        { key: "registry:doc.parse@2", risk: "read", note: "xlsx/pdf → таблица" },
        { key: "registry:space.save_artifact@1", risk: "write", note: "отчёт файлом" },
        { key: "registry:web.fetch@1", risk: "read" },
      ],
    },
  ],
  models: [
    { provider: "deepseek", id: "deepseek-chat", label: "DeepSeek Chat", hint: "быстрая, дешёвая" },
    { provider: "deepseek", id: "deepseek-reasoner", label: "DeepSeek Reasoner", hint: "медленнее, точнее в расчётах" },
  ],
  roles: [
    { id: "accountant", label: "Бухгалтер" },
    { id: "finance-director", label: "Финансовый директор" },
    { id: "agent-author", label: "Автор агентов" },
    { id: "platform-admin", label: "Администратор платформы" },
    { id: "employee", label: "Сотрудник" },
  ],
  triggers: [
    {
      kind: "mail",
      mailbox: "payments@company",
      from: "*@bank.ru",
      subjectContains: "выписка",
      attachments: ["xlsx", "csv", "pdf"],
      task: "Разнеси платежи из вложенной сверки по инвойсам",
    },
    { kind: "schedule", cron: "0 19 * * 1-5", human: "Каждый будний день в 19:00", timezone: "Europe/Moscow", task: "Собери отчёт о дневном обороте и отправь финдиректору" },
  ],
  runAs: { account: "agent:payments-recon", role: "Бухгалтерия" },
  approvals: {
    byRisk: { read: "never", write: "never", external: "never", irreversible: "forbidden" },
    rules: [
      { tool: "mcp:invoices/payments.apply", when: "amount > 500 000", then: { approval: "always", approver: "role:accountant" } },
      { tool: "mcp:invoices/payments.apply", when: "инвойс не однозначен", then: { skip: "не выполнять, в «Нераспознанные»" } },
    ],
    timeout: "24 ч",
    onTimeout: "отклонить и сообщить владельцу",
  },
  constraints: [{ tool: "mcp:mail-payments/mail.send", arg: "to", values: ["cfo@company", "buh@company"] }],
  maxWrites: 1000,
  access: { edit: ["agent-author"], publish: ["platform-admin"] },
  visibility: "department",
  journal: [
    { at: "2026-12-08T19:00:00+03:00", trigger: "schedule", title: "отчёт за день", outcome: "отправлен CFO", tone: "ok", version: 2 },
    { at: "2026-12-08T10:14:00+03:00", trigger: "mail", title: "выписка Сбер 0812", outcome: "131 разнесено · 3 ждут · 8 вручную", tone: "warn", version: 2 },
    { at: "2026-12-07T10:02:00+03:00", trigger: "mail", title: "выписка Сбер 0712", outcome: "126 разнесено · 2 вручную", tone: "ok", version: 2 },
  ],
  trace: {
    title: "Пробный запуск · образец сверка_0812.xlsx · 142 платежа",
    steps: [
      { tool: "mail.read", risk: "read", state: "done", time: "0,3 с" },
      { tool: "doc.parse", risk: "read", state: "done", time: "1,1 с", note: "142 строки" },
      { tool: "invoices.search", risk: "read", count: 142, state: "done", time: "4,2 с" },
      { tool: "payments.apply", risk: "write", count: 131, state: "dry", note: "пробно — не выполнено" },
      { tool: "payments.apply", risk: "write", count: 3, state: "waiting", note: "> 500 000 → бухгалтеру" },
      { tool: "нераспознанные: 8", risk: null, state: "handoff", note: "письмо бухгалтеру (пробно)" },
    ],
    summary: "Разнесено бы 131 на 48,2 млн, 3 ждут согласования, 8 вручную",
  },
  savedAt: "2026-12-08T15:42:00+03:00",
};
