import diff from "microdiff";
import type { T } from "@/lib/i18n";
import { POLICY_LABEL, RISK_LABEL, shortName, type BuilderForm, type Policy, type Risk } from "./model";

/** Разделы конструктора (концепт конструктора 5.1–5.9 и 8). Подписи — ключи перевода, переводятся при показе. */
export const SECTIONS = [
  { key: "basics", label: "Основное" },
  { key: "launch", label: "Запуск" },
  { key: "instructions", label: "Инструкции" },
  { key: "model", label: "Модель" },
  { key: "tools", label: "Инструменты" },
  { key: "approvals", label: "Согласования" },
  { key: "limits", label: "Лимиты" },
  { key: "access", label: "Доступ" },
  { key: "starters", label: "Примеры" },
  { key: "journal", label: "Журнал запусков" },
] as const;
export type SectionKey = (typeof SECTIONS)[number]["key"];

/** Раздел по пути поля формы или спеки (design, решение 5). */
export function sectionOf(path: string): SectionKey {
  const head = path.split(/[.[]/)[0];
  switch (head) {
    case "tools":
    case "capabilities":
      return "tools";
    case "limits":
      return "limits";
    case "model":
      return "model";
    case "instructions":
    case "skills":
      return "instructions";
    case "access":
      return "access";
    case "starters":
      return "starters";
    default:
      return "basics";
  }
}

export interface Change {
  section: SectionKey;
  label: string;
  before?: string;
  after?: string;
}

const FIELD_LABEL: Record<string, string> = {
  id: "Идентификатор",
  title: "Название",
  description: "Описание",
  owner: "Владелец",
  "model.provider": "Поставщик модели",
  "model.id": "Модель",
  "model.reasoning": "Уровень рассуждения",
  "limits.maxSteps": "Шагов за запуск",
  "limits.maxTokens": "Токенов за запуск",
  "limits.timeout": "Время запуска",
  "capabilities.canCreateWatch": "Создаёт наблюдения",
};
/** Подпись поля для отличий: `starters.1` → «Пример 2», `access.run.0` → «Запуск: роль». */
export function fieldLabel(path: string, t: T): string {
  if (FIELD_LABEL[path]) return t(FIELD_LABEL[path]);
  let m = /^starters\.(\d+)$/.exec(path);
  if (m) return t("Пример {n}", { n: Number(m[1]) + 1 });
  if (/^access\.run\.\d+$/.test(path)) return t("Запуск: роль");
  if (/^capabilities\.canRunAgents\.\d+$/.test(path)) return t("Запускает агента");
  m = /^skills\.(\d+)\.(name|description)$/.exec(path);
  if (m) return m[2] === "name" ? t("Навык {n}: имя", { n: Number(m[1]) + 1 }) : t("Навык {n}: когда нужен", { n: Number(m[1]) + 1 });
  if (/^skills\.\d+$/.test(path)) return t("Навык");
  return path;
}

const show = (v: unknown) => (v === undefined ? undefined : typeof v === "string" ? v : JSON.stringify(v));

/** Отличия формы от действующей версии — по разделам, тексты инструкций и навыков отдельно (их показывает merge-вид). */
export function formChanges(prev: BuilderForm, next: BuilderForm, t: T): Change[] {
  const out: Change[] = [];
  const toolsPrev = new Map(prev.tools.map((x) => [x.key, x.approval]));
  const toolsNext = new Map(next.tools.map((x) => [x.key, x.approval]));
  for (const [k, a] of toolsNext) {
    if (!toolsPrev.has(k)) out.push({ section: "tools", label: t("Добавлен {name}", { name: shortName(k) }), after: t(POLICY_LABEL[a]) });
    else if (toolsPrev.get(k) !== a) out.push({ section: "approvals", label: t("Согласование {name}", { name: shortName(k) }), before: t(POLICY_LABEL[toolsPrev.get(k)!]), after: t(POLICY_LABEL[a]) });
  }
  for (const k of toolsPrev.keys()) if (!toolsNext.has(k)) out.push({ section: "tools", label: t("Убран {name}", { name: shortName(k) }) });

  const strip = (f: BuilderForm) => {
    const rest: Partial<BuilderForm> = { ...f };
    delete rest.tools;
    delete rest.instructions;
    return { ...rest, skills: f.skills.map((s) => ({ name: s.name, description: s.description })) };
  };
  for (const d of diff(strip(prev), strip(next))) {
    const path = d.path.join(".");
    out.push({
      section: sectionOf(path),
      label: fieldLabel(path, t),
      before: d.type === "CREATE" ? undefined : show(d.oldValue),
      after: d.type === "REMOVE" ? undefined : show(d.value),
    });
  }
  if (prev.instructions !== next.instructions) out.push({ section: "instructions", label: t("Текст инструкций") });
  for (const s of next.skills) {
    const p = prev.skills.find((x) => x.name === s.name);
    if (p && p.text !== s.text) out.push({ section: "instructions", label: t("Текст навыка {name}", { name: s.name }) });
  }
  return out;
}

export type DangerCode = "tool_added" | "approval_weakened" | "limit_raised" | "access_widened" | "capability_added";
export interface Danger {
  code: DangerCode;
  text: string;
}

/** Порядок строгости политик: ослаблением считается переход к менее строгой (design, решение 4). */
const STRICTNESS: Record<Policy, number> = { never: 0, steered: 1, auto: 1, once: 2, always: 3 };
export const weakened = (from: Policy, to: Policy) => STRICTNESS[to] < STRICTNESS[from];

/**
 * «Стало опаснее» для показа в консоли. Сервер считает то же самое при публикации (`riskDelta`),
 * здесь — для макета и мгновенной подсказки до сохранения.
 */
export function dangers(prev: BuilderForm | null, next: BuilderForm, riskOf: (key: string) => Risk | null, t: T): Danger[] {
  const out: Danger[] = [];
  const before = new Map((prev?.tools ?? []).map((x) => [x.key, x.approval]));
  for (const tool of next.tools) {
    const risk = riskOf(tool.key);
    const was = before.get(tool.key);
    if (was === undefined) {
      if (risk !== "read") out.push({ code: "tool_added", text: t("Новый инструмент {name} — {risk}", { name: shortName(tool.key), risk: risk ? t(RISK_LABEL[risk]) : t("без класса") }) });
    } else if (weakened(was, tool.approval)) {
      out.push({ code: "approval_weakened", text: t("{name}: «{from}» → «{to}»", { name: shortName(tool.key), from: t(POLICY_LABEL[was]), to: t(POLICY_LABEL[tool.approval]) }) });
    }
  }
  if (next.capabilities.canCreateWatch && !prev?.capabilities.canCreateWatch) out.push({ code: "capability_added", text: t("Создаёт наблюдения") });
  const ran = new Set(prev?.capabilities.canRunAgents ?? []);
  const newRuns = next.capabilities.canRunAgents.filter((a) => !ran.has(a));
  if (newRuns.length) out.push({ code: "capability_added", text: t("Запускает ещё агентов: {agents}", { agents: newRuns.join(", ") }) });
  if (prev) {
    for (const k of ["maxSteps", "maxTokens"] as const) if (next.limits[k] > prev.limits[k]) out.push({ code: "limit_raised", text: `${fieldLabel(`limits.${k}`, t)}: ${prev.limits[k]} → ${next.limits[k]}` });
    if (durationMs(next.limits.timeout) > durationMs(prev.limits.timeout)) out.push({ code: "limit_raised", text: t("Время запуска: {from} → {to}", { from: prev.limits.timeout, to: next.limits.timeout }) });
    const added = next.access.run.filter((r) => !prev.access.run.includes(r));
    if (added.length) out.push({ code: "access_widened", text: t("Запуск разрешён ещё: {roles}", { roles: added.join(", ") }) });
  }
  return out;
}

const UNIT = { ms: 1, s: 1e3, m: 6e4, h: 3.6e6, d: 8.64e7 } as const;
export function durationMs(v: string): number {
  const m = /^(\d+)(ms|s|m|h|d)$/.exec(v);
  return m ? Number(m[1]) * UNIT[m[2] as keyof typeof UNIT] : 0;
}
