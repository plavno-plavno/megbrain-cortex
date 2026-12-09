import { z } from "zod";

/**
 * Модель формы конструктора агентов (концепт конструктора, раздел 5; design agent-builder, решение 7).
 * Форма — удобный для экрана вид черновика: тексты прямо в полях, инструменты — плоским списком.
 * В спеку core (`AgentSpec`) она превращается функцией `toSpec`, обратно — `fromSpec`.
 */

export const POLICIES = ["never", "once", "always", "auto", "steered"] as const;
export type Policy = (typeof POLICIES)[number];
/** Подписи политик согласования на экране (концепт конструктора 5.6). */
export const POLICY_LABEL: Record<Policy, string> = {
  never: "Без согласования",
  once: "Один раз за сессию",
  always: "Каждый раз",
  auto: "Решает модель-контролёр",
  steered: "При чужих сообщениях",
};

export const RISKS = ["read", "write", "external", "irreversible"] as const;
export type Risk = (typeof RISKS)[number];
export const RISK_LABEL: Record<Risk, string> = { read: "чтение", write: "запись", external: "внешнее", irreversible: "необратимое" };

const name = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,99}$/, "Только латиница в нижнем регистре, цифры, «.», «_», «-»");
const duration = z.string().regex(/^[1-9]\d*(ms|s|m|h|d)$/, "Длительность вида 30m, 2h");

/** Инструмент в форме: ключ `mcp:{подключение}/{инструмент}` или `registry:{имя}@{версия}` и политика согласования. */
export const FormTool = z.object({
  key: z.string().regex(/^(mcp:[a-z0-9][a-z0-9._-]*\/.+|registry:[a-z0-9][a-z0-9._-]*@[1-9]\d*)$/, "Неверный ключ инструмента"),
  approval: z.enum(POLICIES),
});
export type FormTool = z.infer<typeof FormTool>;

export const FormSkill = z.object({
  name,
  description: z.string().min(1, "Опишите, когда агенту нужен навык").max(1000),
  text: z.string().min(1, "Пустой навык").max(200_000),
});
export type FormSkill = z.infer<typeof FormSkill>;

export const BuilderForm = z.object({
  id: name,
  title: z.string().trim().min(1, "Нужно название").max(200),
  description: z.string().max(1000),
  owner: z.string().min(1, "Нужен владелец").max(200),
  instructions: z.string().min(1, "Инструкции пустые").max(400_000),
  skills: z.array(FormSkill).max(100),
  model: z.object({
    provider: z.string().min(1).max(100),
    id: z.string().min(1, "Выберите модель").max(200),
    reasoning: z.enum(["none", "low", "medium", "high"]).optional(),
  }),
  tools: z.array(FormTool).max(500),
  limits: z.object({
    maxSteps: z.number({ error: "Число" }).int().min(1, "Не меньше 1").max(10_000, "Не больше 10 000"),
    maxTokens: z.number({ error: "Число" }).int().min(1, "Не меньше 1").max(100_000_000, "Не больше 100 000 000"),
    timeout: duration,
  }),
  /** Возможности главного агента: наблюдения и запуск других агентов (концепт конструктора 5.5). */
  capabilities: z.object({ canCreateWatch: z.boolean(), canRunAgents: z.array(name).max(100) }),
  /** Роли, которым разрешён запуск агента (концепт конструктора 5.8, «Кто запускает»). */
  access: z.object({ run: z.array(z.string().min(1)).max(100) }),
  starters: z.array(z.string().trim().min(1, "Пустой пример").max(200)).max(6, "Не больше шести примеров"),
});
export type BuilderForm = z.infer<typeof BuilderForm>;

/** Спека core в том виде, в каком её хранит cortex и получает runtime. */
export interface AgentSpecLike {
  id: string;
  version: number;
  owner: { tenant: string; createdBy: string };
  model: { provider: string; id: string; reasoning?: "none" | "low" | "medium" | "high" };
  instructions: string;
  skills: { name: string; description: string; ref: string }[];
  tools: ({ ref: string; approval?: Policy } | { ref: string; allow: (string | { name: string; approval?: Policy })[] })[];
  subagents: string[];
  capabilities: { canCreateWatch: boolean; canRunAgents: string[] };
  limits: { maxSteps: number; maxTokens: number; timeout: string };
}

/** Ссылки на тексты версии — так их пишет cortex при публикации (design, решение 3). */
export const blobRefs = (tenant: string, id: string, version: number) => ({
  instructions: `blob://agents/${tenant}/${id}/${version}/instructions.md`,
  skill: (skill: string) => `blob://agents/${tenant}/${id}/${version}/skills/${skill}.md`,
});

/** Форма → спека. Инструменты одного подключения собираются в одну ссылку `mcp:` в порядке появления. */
export function toSpec(form: BuilderForm, at: { tenant: string; version: number; createdBy: string }): AgentSpecLike {
  const refs = blobRefs(at.tenant, form.id, at.version);
  const tools: AgentSpecLike["tools"] = [];
  const byConn = new Map<string, { ref: string; allow: (string | { name: string; approval?: Policy })[] }>();
  for (const t of form.tools) {
    if (t.key.startsWith("registry:")) {
      tools.push(t.approval === "never" ? { ref: t.key } : { ref: t.key, approval: t.approval });
      continue;
    }
    const slash = t.key.indexOf("/");
    const ref = t.key.slice(0, slash);
    const toolName = t.key.slice(slash + 1);
    let entry = byConn.get(ref);
    if (!entry) {
      entry = { ref, allow: [] };
      byConn.set(ref, entry);
      tools.push(entry);
    }
    entry.allow.push(t.approval === "never" ? toolName : { name: toolName, approval: t.approval });
  }
  return {
    id: form.id,
    version: at.version,
    owner: { tenant: at.tenant, createdBy: at.createdBy },
    model: form.model.reasoning ? { ...form.model } : { provider: form.model.provider, id: form.model.id },
    instructions: refs.instructions,
    skills: form.skills.map((s) => ({ name: s.name, description: s.description, ref: refs.skill(s.name) })),
    tools,
    subagents: [],
    capabilities: { canCreateWatch: form.capabilities.canCreateWatch, canRunAgents: [...form.capabilities.canRunAgents] },
    limits: { ...form.limits },
  };
}

/** Спека и тексты → форма (черновик из действующей версии). */
export function fromSpec(spec: AgentSpecLike, texts: { instructions: string; skills: Record<string, string> }, meta: { title: string; description: string; starters: string[]; run: string[] }): BuilderForm {
  const tools: FormTool[] = [];
  for (const t of spec.tools) {
    if ("allow" in t) for (const a of t.allow) tools.push(typeof a === "string" ? { key: `${t.ref}/${a}`, approval: "never" } : { key: `${t.ref}/${a.name}`, approval: a.approval ?? "never" });
    else tools.push({ key: t.ref, approval: t.approval ?? "never" });
  }
  return {
    id: spec.id,
    title: meta.title,
    description: meta.description,
    owner: spec.owner.createdBy,
    instructions: texts.instructions,
    skills: spec.skills.map((s) => ({ name: s.name, description: s.description, text: texts.skills[s.name] ?? "" })),
    model: { ...spec.model },
    tools,
    capabilities: { canCreateWatch: spec.capabilities?.canCreateWatch ?? false, canRunAgents: [...(spec.capabilities?.canRunAgents ?? [])] },
    limits: { ...spec.limits },
    access: { run: [...meta.run] },
    starters: [...meta.starters],
  };
}

/** Упоминания инструментов в инструкциях: `/имя` в начале строки или после пробела (концепт конструктора 5.3). */
export const MENTION = /(?<=^|[\s(«"])\/([a-z0-9][a-z0-9._-]*[a-z0-9])/g;

export function mentions(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(MENTION)) out.add(m[1]);
  return [...out];
}

/** Класс подсветки упоминания: подключённый инструмент — `cm-mention`, неподключённый — `cm-mention-missing`. */
export const mentionClass = (name: string, known: Set<string>) => (known.has(name) ? "cm-mention" : "cm-mention-missing");

/** Разметка подсветки упоминаний в тексте (её же строит редактор инструкций): отрезок `/имя` и класс. */
export function mentionMarks(text: string, known: Set<string>): { from: number; to: number; name: string; cls: string }[] {
  return [...text.matchAll(MENTION)].map((m) => ({ from: m.index, to: m.index + m[0].length, name: m[1], cls: mentionClass(m[1], known) }));
}

/** Короткое имя инструмента для упоминаний: `payments.apply` из `mcp:invoices/payments.apply`, `doc.parse` из `registry:doc.parse@2`. */
export const shortName = (key: string) => (key.startsWith("registry:") ? key.slice(9).replace(/@\d+$/, "") : key.slice(key.indexOf("/") + 1));
