import { describe, expect, it } from "vitest";
import { BuilderForm, fromSpec, mentionMarks, mentions, shortName, toSpec } from "./model";
import { PAYMENTS_RECON } from "./fixture";
import { dangers, formChanges, sectionOf } from "./diff";
import type { T } from "@/lib/i18n";

/** Fallback translation without dictionary: key with interpolations, matching the Russian source string. */
const t: T = (s, v) => (v ? s.replace(/\{(\w+)\}/g, (m, k: string) => (k in v ? String(v[k]) : m)) : s);
const riskOf = (key: string) => PAYMENTS_RECON.catalog.flatMap((g) => g.tools).find((t) => t.key === key)?.risk ?? null;

describe("фикстура «Сверка платежей»", () => {
  it("черновик и действующая версия проходят схему формы", () => {
    expect(BuilderForm.safeParse(PAYMENTS_RECON.form).error?.issues).toBeUndefined();
    expect(BuilderForm.safeParse(PAYMENTS_RECON.current.form).error?.issues).toBeUndefined();
  });
  it("все инструменты черновика есть в каталоге подключений", () => {
    for (const t of PAYMENTS_RECON.form.tools) expect(riskOf(t.key)).not.toBeNull();
  });
  it("все упомянутые в инструкциях инструменты подключены", () => {
    const short = PAYMENTS_RECON.form.tools.map((t) => shortName(t.key));
    for (const m of mentions(PAYMENTS_RECON.form.instructions)) expect(short).toContain(m);
  });
});

describe("форма ↔ спека", () => {
  const at = { tenant: "acme", version: 3, createdBy: "user:anna.petrova" };
  it("инструменты подключения собираются в одну ссылку mcp:, политика never не пишется", () => {
    const spec = toSpec(PAYMENTS_RECON.form, at);
    expect(spec.tools).toContainEqual({ ref: "mcp:invoices", allow: ["invoices.search", "payments.apply"] });
    expect(spec.tools).toContainEqual({ ref: "registry:doc.parse@2" });
    expect(spec.instructions).toBe("blob://agents/acme/payments-recon/3/instructions.md");
    expect(spec.skills[0].ref).toBe("blob://agents/acme/payments-recon/3/skills/matching-rules.md");
  });
  it("политика согласования сохраняется туда и обратно", () => {
    const form = {
      ...PAYMENTS_RECON.form,
      tools: [
        { key: "mcp:invoices/payments.apply", approval: "always" as const },
        { key: "registry:doc.parse@2", approval: "once" as const },
      ],
    };
    const spec = toSpec(form, at);
    const back = fromSpec(spec, { instructions: form.instructions, skills: { "matching-rules": form.skills[0].text } }, { title: form.title, description: form.description, starters: form.starters, run: form.access.run });
    expect(back.tools).toEqual(form.tools);
    expect(back).toEqual({ ...form, owner: "user:anna.petrova" });
  });
});

describe("упоминания", () => {
  it("находит /инструмент в начале строки и после пробела, но не в путях", () => {
    expect(mentions("/mail.read и через /doc.parse, а не a/b.c или http://x/y")).toEqual(["mail.read", "doc.parse"]);
  });
  it("подсветка: подключённый инструмент — фиолетовым, неподключённый — предупреждением; отрезок включает «/»", () => {
    const text = "Сначала /mail.read, затем (/payments.apply) и /mail.read снова; путь a/b.c не трогаем";
    const marks = mentionMarks(text, new Set(["mail.read"]));
    expect(marks.map((m) => [text.slice(m.from, m.to), m.cls])).toEqual([
      ["/mail.read", "cm-mention"],
      ["/payments.apply", "cm-mention-missing"],
      ["/mail.read", "cm-mention"],
    ]);
  });
  it("подсветка: имя не заканчивается точкой или дефисом", () => {
    expect(mentionMarks("/doc.parse.", new Set()).map((m) => m.name)).toEqual(["doc.parse"]);
  });
});

describe("отличия и «Стало опаснее»", () => {
  it("правка черновика сверки: новый инструмент записи и поднятый лимит шагов", () => {
    const d = dangers(PAYMENTS_RECON.current.form, PAYMENTS_RECON.form, riskOf, t);
    expect(d.map((x) => x.code).sort()).toEqual(["limit_raised", "tool_added"]);
  });
  it("правка только инструкций не опаснее", () => {
    const prev = PAYMENTS_RECON.form;
    expect(dangers(prev, { ...prev, instructions: prev.instructions + "\nЕщё правило." }, riskOf, t)).toEqual([]);
  });
  it("ослабление согласования always → never опаснее", () => {
    const prev = { ...PAYMENTS_RECON.form, tools: [{ key: "mcp:invoices/payments.apply", approval: "always" as const }] };
    const next = { ...prev, tools: [{ key: "mcp:invoices/payments.apply", approval: "never" as const }] };
    expect(dangers(prev, next, riskOf, t).map((x) => x.code)).toEqual(["approval_weakened"]);
  });
  it("первая версия: опасны все инструменты выше чтения", () => {
    expect(dangers(null, PAYMENTS_RECON.form, riskOf, t)).toHaveLength(3);
  });
  it("платформенные инструменты page.create@1, doc.create@1, doc.read@1, doc.edit@1 и locked-инструменты каталога не попадают в «Стало опаснее»", () => {
    const prev = PAYMENTS_RECON.form;
    const next = {
      ...prev,
      tools: [
        ...prev.tools,
        { key: "registry:page.create@1", approval: "never" as const },
        { key: "registry:doc.create@1", approval: "never" as const },
        { key: "registry:doc.read@1", approval: "never" as const },
        { key: "registry:doc.edit@1", approval: "never" as const },
      ],
    };
    expect(dangers(prev, next, riskOf, t)).toEqual([]);

    const withDynamicLocked = {
      ...prev,
      tools: [...prev.tools, { key: "registry:slides.create@1", approval: "never" as const }],
    };
    expect(dangers(prev, withDynamicLocked, riskOf, t, new Set(["registry:slides.create@1"]))).toEqual([]);
  });
  it("изменения разложены по разделам", () => {
    const c = formChanges(PAYMENTS_RECON.current.form, PAYMENTS_RECON.form, t);
    expect(new Set(c.map((x) => x.section))).toEqual(new Set(["tools", "limits", "starters", "instructions"]));
    expect(sectionOf("limits.maxSteps")).toBe("limits");
    expect(sectionOf("skills.0.name")).toBe("instructions");
  });
});

describe("agent-builder: группа «Агенты» и наблюдения", () => {
  const t = ((s: string, v?: Record<string, unknown>) => (v ? s.replace(/\{(\w+)\}/g, (_, k) => String(v[k])) : s)) as never;
  it("Возможности сохраняются при правке — toSpec/fromSpec переносят наблюдения и запускаемых агентов", () => {
    const form = { ...PAYMENTS_RECON.form, capabilities: { canCreateWatch: true, canRunAgents: ["sales-report"] } };
    const spec = toSpec(form, { tenant: "acme", version: 3, createdBy: "user:1" });
    expect(spec.capabilities).toEqual({ canCreateWatch: true, canRunAgents: ["sales-report"] });
    const back = fromSpec(spec, { instructions: form.instructions, skills: {} }, { title: form.title, description: form.description, starters: form.starters, run: form.access.run });
    expect(back.capabilities).toEqual(form.capabilities);
  });
  it("новые возможности — в «Стало опаснее», снятые — нет", () => {
    const prev = PAYMENTS_RECON.form;
    const next = { ...prev, capabilities: { canCreateWatch: true, canRunAgents: ["sales-report"] } };
    const codes = dangers(prev, next, () => "read", t).filter((d) => d.code === "capability_added");
    expect(codes.map((d) => d.text)).toEqual(["Создаёт наблюдения", "Запускает ещё агентов: sales-report"]);
    expect(dangers(next, prev, () => "read", t).filter((d) => d.code === "capability_added")).toEqual([]);
  });
});
