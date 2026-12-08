import diff from "microdiff";
import { POLICY_LABEL, RISK_LABEL, shortName, type BuilderForm, type Policy, type Risk } from "./model";

/** Разделы конструктора (концепт конструктора 5.1–5.9 и 8). */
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
};
/** Подпись поля для отличий: `starters.1` → «Пример 2», `access.run.0` → «Запуск: роль». */
export function fieldLabel(path: string): string {
  if (FIELD_LABEL[path]) return FIELD_LABEL[path];
  let m = /^starters\.(\d+)$/.exec(path);
  if (m) return `Пример ${Number(m[1]) + 1}`;
  if (/^access\.run\.\d+$/.test(path)) return "Запуск: роль";
  m = /^skills\.(\d+)\.(name|description)$/.exec(path);
  if (m) return `Навык ${Number(m[1]) + 1}: ${m[2] === "name" ? "имя" : "когда нужен"}`;
  if (/^skills\.\d+$/.test(path)) return "Навык";
  return path;
}

const show = (v: unknown) => (v === undefined ? undefined : typeof v === "string" ? v : JSON.stringify(v));

/** Отличия формы от действующей версии — по разделам, тексты инструкций и навыков отдельно (их показывает merge-вид). */
export function formChanges(prev: BuilderForm, next: BuilderForm): Change[] {
  const out: Change[] = [];
  const toolsPrev = new Map(prev.tools.map((t) => [t.key, t.approval]));
  const toolsNext = new Map(next.tools.map((t) => [t.key, t.approval]));
  for (const [k, a] of toolsNext) {
    if (!toolsPrev.has(k)) out.push({ section: "tools", label: `Добавлен ${shortName(k)}`, after: POLICY_LABEL[a] });
    else if (toolsPrev.get(k) !== a) out.push({ section: "approvals", label: `Согласование ${shortName(k)}`, before: POLICY_LABEL[toolsPrev.get(k)!], after: POLICY_LABEL[a] });
  }
  for (const k of toolsPrev.keys()) if (!toolsNext.has(k)) out.push({ section: "tools", label: `Убран ${shortName(k)}` });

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
      label: fieldLabel(path),
      before: d.type === "CREATE" ? undefined : show(d.oldValue),
      after: d.type === "REMOVE" ? undefined : show(d.value),
    });
  }
  if (prev.instructions !== next.instructions) out.push({ section: "instructions", label: "Текст инструкций" });
  for (const s of next.skills) {
    const p = prev.skills.find((x) => x.name === s.name);
    if (p && p.text !== s.text) out.push({ section: "instructions", label: `Текст навыка ${s.name}` });
  }
  return out;
}

export type DangerCode = "tool_added" | "approval_weakened" | "limit_raised" | "access_widened";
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
export function dangers(prev: BuilderForm | null, next: BuilderForm, riskOf: (key: string) => Risk | null): Danger[] {
  const out: Danger[] = [];
  const before = new Map((prev?.tools ?? []).map((t) => [t.key, t.approval]));
  for (const t of next.tools) {
    const risk = riskOf(t.key);
    const was = before.get(t.key);
    if (was === undefined) {
      if (risk !== "read") out.push({ code: "tool_added", text: `Новый инструмент ${shortName(t.key)} — ${risk ? RISK_LABEL[risk] : "без класса"}` });
    } else if (weakened(was, t.approval)) {
      out.push({ code: "approval_weakened", text: `${shortName(t.key)}: «${POLICY_LABEL[was]}» → «${POLICY_LABEL[t.approval]}»` });
    }
  }
  if (prev) {
    for (const k of ["maxSteps", "maxTokens"] as const)
      if (next.limits[k] > prev.limits[k]) out.push({ code: "limit_raised", text: `${fieldLabel(`limits.${k}`)}: ${prev.limits[k]} → ${next.limits[k]}` });
    if (durationMs(next.limits.timeout) > durationMs(prev.limits.timeout)) out.push({ code: "limit_raised", text: `Время запуска: ${prev.limits.timeout} → ${next.limits.timeout}` });
    const added = next.access.run.filter((r) => !prev.access.run.includes(r));
    if (added.length) out.push({ code: "access_widened", text: `Запуск разрешён ещё: ${added.join(", ")}` });
  }
  return out;
}

const UNIT = { ms: 1, s: 1e3, m: 6e4, h: 3.6e6, d: 8.64e7 } as const;
export function durationMs(v: string): number {
  const m = /^(\d+)(ms|s|m|h|d)$/.exec(v);
  return m ? Number(m[1]) * UNIT[m[2] as keyof typeof UNIT] : 0;
}
