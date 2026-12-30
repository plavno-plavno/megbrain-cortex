"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FormProvider, useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Loader2, Lock } from "lucide-react";
import { api, ApiError, fmt } from "@/lib/api";
import { navigate } from "@/lib/nav";
import { useT, type T } from "@/lib/i18n";
import { Badge, Card, List, Notice } from "@/components/ui/fields";
import { Button } from "@/components/ui/button";
import { Confirm } from "@/components/confirm";
import type { CatalogGroup } from "@/lib/builder/fixture";
import { BuilderForm, fromSpec, mentions, shortName, toSpec, type AgentSpecLike, type Risk } from "@/lib/builder/model";
import { dangers as dangersOf, formChanges, SECTIONS, sectionOf, type SectionKey } from "@/lib/builder/diff";
import { flattenErrors, sectionStates, type Issue } from "@/lib/builder/states";
import { BuilderContext, type BuilderEnv } from "./context";
import { BuilderShell, PanelTabs } from "./shell";
import { SECTION_VIEW } from "./sections";
import { DiffView } from "./diff-view";
import { PublishDialog } from "./publish-dialog";
import { AssistantPanel } from "./assistant";

interface Texts {
  instructions: string;
  skills: Record<string, string>;
}
interface Meta {
  title: string;
  description: string;
  starters: string[];
  run: string[];
}
interface DraftView {
  agentId: string;
  spec: AgentSpecLike;
  texts: Texts;
  meta: Meta;
  state: "draft" | "review";
  revision: number;
  baseVersion: number | null;
  submittedBy: string | null;
  note: string | null;
  reviewNote: string | null;
  updatedBy: string;
  updatedAt: string;
}
interface Summary {
  id: string;
  title: string;
  description: string;
  owner: string;
  origin?: "tenant" | "platform";
  kind?: "custom" | "system";
  status: string;
  source: "ci" | "builder" | "platform";
  currentVersion: number | null;
  starters: string[];
  versions: { version: number; uploadedBy: string; createdAt: string }[];
}
interface VersionContent {
  agentId: string;
  version: number;
  uploadedBy: string;
  createdAt: string;
  spec: AgentSpecLike;
  texts: Texts;
}
interface Catalog {
  groups: {
    ref: string;
    title: string;
    subtitle?: string;
    tools: {
      key: string;
      name: string;
      description?: string;
      riskClass: Risk | null;
      locked?: boolean;
      autoAttach?: "none" | "client-facing";
    }[];
  }[];
  models: { provider: string; id: string; label: string; hint: string }[];
  roles: { id: string; label: string }[];
  agents: { id: string; title: string; description: string }[];
}
interface Diff {
  baseVersion: number | null;
  current: { spec: AgentSpecLike; texts: Texts; run: string[] } | null;
}
interface Check {
  requiresReview?: boolean;
  revision?: number;
  valid: boolean;
  errors: Issue[];
  warnings: Issue[];
}

/** Future-stage concept sections (triggers, conditional approvals) — hidden on the live screen. */
const HIDDEN: SectionKey[] = ["launch", "approvals"];

/** Validation server messages — standard ones are mapped to localized messages; `{x}` is the expression part in parentheses. Translated via t. */
const SERVER_MSG: [RegExp, string][] = [
  [/^instructions are empty$/, "Инструкции пустые"],
  [/^title is required$/, "Нужно название"],
  [/^skill (\S+) has no text$/, "У навыка {x} нет текста"],
  [/^unknown role (\S+)$/, "Нет роли {x}"],
  [/^\/(\S+) is mentioned but not connected$/, "Инструмент /{x} упомянут, но не подключён"],
];
const ru = (m: string, t: T) => {
  for (const [re, key] of SERVER_MSG) {
    const hit = re.exec(m);
    if (hit) return t(key, { x: hit[1] ?? "" });
  }
  return m;
};

const formOf = (spec: AgentSpecLike, texts: Texts, meta: Meta): BuilderForm => {
  const f = fromSpec(
    {
      ...spec,
      skills: spec.skills ?? [],
      tools: spec.tools ?? [],
      model: spec.model ?? { provider: "deepseek", id: "" },
      limits: spec.limits ?? { maxSteps: 50, maxTokens: 1_000_000, timeout: "30m" },
      owner: spec.owner ?? { tenant: "", createdBy: "" },
    },
    { instructions: texts.instructions ?? "", skills: texts.skills ?? {} },
    meta,
  );
  return f;
};

/** API draft payload: spec from the form (text refs and version number are populated by cortex), texts, and metadata. */
const draftBody = (form: BuilderForm, revision: number) => ({
  revision,
  spec: toSpec(form, { tenant: "-", version: 1, createdBy: form.owner }),
  texts: { instructions: form.instructions, skills: Object.fromEntries(form.skills.map((s) => [s.name, s.text])) },
  meta: { title: form.title, description: form.description, starters: form.starters, run: form.access.run },
});

/**
 * Live builder screen (change agent-builder, group 7): same UI as the mockup, backed by cortex data.
 * Edits are saved to the draft after 1 s; the active version remains unchanged until published.
 */
export function BuilderEditor({ agentId, me, canEdit, canPublish }: { agentId: string; me: string; canEdit: boolean; canPublish: boolean }) {
  const t = useT();
  const [summary, setSummary] = useState<Summary | null>(null);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [draft, setDraft] = useState<DraftView | null>(null);
  const [base, setBase] = useState<BuilderForm | null>(null);
  const [platformContent, setPlatformContent] = useState<VersionContent | null>(null);
  const [ciLocked, setCiLocked] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [key, setKey] = useState(0);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [s, c] = await Promise.all([api<Summary>(`/admin/agents/${encodeURIComponent(agentId)}/builder`), api<Catalog>("/admin/agents/builder/catalog")]);
      setSummary(s);
      setCatalog(c);
      if (s.kind === "system" || s.source === "platform" || s.origin === "platform") {
        setDraft(null);
        setCiLocked(false);
        const content =
          s.currentVersion !== null
            ? await api<VersionContent>(`/admin/agents/${encodeURIComponent(agentId)}/versions/${s.currentVersion}/content`).catch(() => null)
            : null;
        setPlatformContent(content);
        setKey((k) => k + 1);
        return;
      }
      setPlatformContent(null);
      let d: DraftView | null = null;
      try {
        d = canEdit ? await api<DraftView>(`/admin/agents/${encodeURIComponent(agentId)}/draft`, { method: "POST", body: {} }) : await api<DraftView>(`/admin/agents/${encodeURIComponent(agentId)}/draft`);
        setCiLocked(false);
      } catch (e) {
        if (e instanceof ApiError && e.code === "agent_managed_by_ci") setCiLocked(true);
        else if (!(e instanceof ApiError && e.code === "draft_not_found")) throw e;
      }
      setDraft(d);
      if (d) {
        const diff = await api<Diff>(`/admin/agents/${encodeURIComponent(agentId)}/draft/diff`);
        setBase(diff.current ? formOf(diff.current.spec, diff.current.texts, { title: s.title, description: s.description, starters: s.starters, run: diff.current.run }) : null);
      }
      setKey((k) => k + 1);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t("Не удалось открыть агента"));
    }
  }, [agentId, canEdit, t]);
  useEffect(() => {
    void load();
  }, [load]);

  if (error) return <Notice tone="bad">{error}</Notice>;
  if (!summary || !catalog) return <Loading />;
  if (summary.kind === "system" || summary.source === "platform" || summary.origin === "platform") {
    return <PlatformAgentView summary={summary} content={platformContent} />;
  }
  if (ciLocked || !draft) return <CiView summary={summary} canEdit={canEdit} onAdopted={load} />;
  return <Editor key={key} summary={summary} catalog={catalog} draft={draft} base={base} me={me} canEdit={canEdit} canPublish={canPublish} reload={load} />;
}

/** Platform-managed system agent: strictly read-only inspection (no adopt, draft, assistant, publish, or rollback). */
function PlatformAgentView({ summary, content }: { summary: Summary; content: VersionContent | null }) {
  const t = useT();
  const [openSkill, setOpenSkill] = useState<string | null>(null);
  const spec = content?.spec;
  const skills = spec?.skills ?? [];
  const tools = spec?.tools ?? [];
  return (
    <div className="mx-auto max-w-4xl space-y-6 px-6 py-10" data-testid="builder-platform">
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="ghost" onClick={() => navigate(`/agents/${encodeURIComponent(summary.id)}`)} data-testid="builder-back">
          {t("← К агентам")}
        </Button>
        <div className="flex-1" />
        <Badge testId="platform-agent-badge">
          <Lock className="mr-1 inline h-3 w-3" />
          {t("Системный агент платформы")}
        </Badge>
        <Badge tone={summary.status === "active" ? "ok" : "bad"}>
          {summary.status === "active" ? t("работает") : t("остановлен")}
        </Badge>
      </div>
      <div>
        <h1 className="text-2xl font-semibold">{summary.title}</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          <span className="font-mono">{summary.id}</span> · {t("Действует v{version} · версий: {count}", { version: summary.currentVersion ?? "—", count: summary.versions.length })}
        </p>
        {summary.description ? <p className="mt-2 text-sm text-muted-foreground">{summary.description}</p> : null}
      </div>
      <Notice testId="platform-notice">
        {t("Системный агент поставляется и обновляется релизами платформы. Редактирование, черновики, публикация, откат и удаление недоступны; при необходимости агент можно остановить в карточке агента.")}
      </Notice>
      <Card title={t("Инструкции")} testId="platform-instructions">
        <pre className="max-h-96 overflow-auto whitespace-pre-wrap rounded-xl bg-muted/60 p-4 font-mono text-xs leading-5">
          {content?.texts.instructions || "—"}
        </pre>
      </Card>
      <Card title={t("Навыки ({count})", { count: skills.length })} testId="platform-skills">
        <List empty={t("Навыков нет.")}>
          {skills.map((s) => {
            const expanded = openSkill === s.name;
            return (
              <li key={s.name} className="border-b border-border px-5 py-3 last:border-b-0" data-testid="platform-skill">
                <div className="flex items-start gap-3">
                  <div className="min-w-0 flex-1">
                    <p className="font-mono text-sm font-medium">{s.name}</p>
                    <p className="text-xs text-muted-foreground">{s.description}</p>
                  </div>
                  <Button variant="ghost" className="px-3 py-1 text-xs" onClick={() => setOpenSkill(expanded ? null : s.name)} data-testid={`platform-skill-toggle-${s.name}`}>
                    {expanded ? t("Скрыть") : t("Текст навыка")}
                  </Button>
                </div>
                {expanded ? (
                  <pre className="mt-3 max-h-80 overflow-auto whitespace-pre-wrap rounded-xl bg-muted/60 p-4 font-mono text-xs leading-5">
                    {content?.texts.skills[s.name] || "—"}
                  </pre>
                ) : null}
              </li>
            );
          })}
        </List>
      </Card>
      <Card title={t("Системные инструменты ({count})", { count: tools.length })} testId="platform-tools">
        <List empty={t("Инструментов нет.")}>
          {tools.map((tool, i) => {
            const ref = typeof tool === "object" && tool && "ref" in tool ? String((tool as { ref: unknown }).ref) : String(i);
            return (
              <li key={ref} className="flex items-center gap-3 border-b border-border px-5 py-3 last:border-b-0" data-testid="platform-tool">
                <span className="flex-1 font-mono text-sm">{shortName(ref)}</span>
                <Badge>{t("Только системный агент")}</Badge>
              </li>
            );
          })}
        </List>
      </Card>
      <Versions summary={summary} canPublish={false} onRollback={() => {}} />
    </div>
  );
}

function Loading() {
  return (
    <div className="grid h-full place-items-center text-muted-foreground" data-testid="builder-loading">
      <Loader2 className="h-5 w-5 animate-spin" />
    </div>
  );
}

/** CI-managed agent: read-only in the builder; "Move to builder" makes the builder the version source. */
function CiView({ summary, canEdit, onAdopted }: { summary: Summary; canEdit: boolean; onAdopted: () => Promise<void> }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const adopt = async () => {
    setBusy(true);
    setErr(null);
    try {
      await api(`/admin/agents/${encodeURIComponent(summary.id)}/adopt`, { method: "POST", body: {} });
      await onAdopted();
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : t("Не удалось перевести агента"));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mx-auto max-w-2xl space-y-5 px-6 py-12" data-testid="builder-ci">
      <Button variant="ghost" onClick={() => navigate("/agents")} data-testid="builder-back">
        {t("← К агентам")}
      </Button>
      <h1 className="text-2xl font-semibold">{summary.title}</h1>
      <Notice testId="ci-notice">
        {t("Версии этого агента загружает CI. В конструкторе он открыт только для просмотра. Чтобы править его здесь, переведите агента в конструктор: после этого загрузка версий из CI для него будет отклоняться.")}
      </Notice>
      {err ? <Notice tone="bad">{err}</Notice> : null}
      <p className="text-sm text-muted-foreground">{t("Действует v{version} · версий: {count}", { version: summary.currentVersion ?? "—", count: summary.versions.length })}</p>
      {canEdit ? (
        <Button onClick={() => void adopt()} disabled={busy || !summary.currentVersion} data-testid="builder-adopt">
          {t("Перевести в конструктор")}
        </Button>
      ) : null}
    </div>
  );
}

type SaveState = { kind: "saved"; at: string } | { kind: "saving" } | { kind: "dirty" } | { kind: "conflict"; by: string } | { kind: "error"; text: string };

function Editor({
  summary,
  catalog,
  draft,
  base,
  me,
  canEdit,
  canPublish,
  reload,
}: {
  summary: Summary;
  catalog: Catalog;
  draft: DraftView;
  base: BuilderForm | null;
  me: string;
  canEdit: boolean;
  canPublish: boolean;
  reload: () => Promise<void>;
}) {
  const t = useT();
  const initial = useMemo(() => formOf(draft.spec, draft.texts, draft.meta), [draft]);
  const methods = useForm<BuilderForm>({ defaultValues: initial, resolver: zodResolver(BuilderForm), mode: "onChange" });
  const form = useWatch({ control: methods.control }) as BuilderForm;
  const [active, setActive] = useState<SectionKey>("basics");
  const [tab, setTab] = useState(canEdit ? "assist" : "check");
  const [publish, setPublish] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [rollback, setRollback] = useState<number | null>(null);
  const [msg, setMsg] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);
  const [save, setSave] = useState<SaveState>({ kind: "saved", at: draft.updatedAt });
  const [state, setState] = useState<{ state: DraftView["state"]; submittedBy: string | null; note: string | null; reviewNote: string | null }>({
    state: draft.state,
    submittedBy: draft.submittedBy,
    note: draft.note,
    reviewNote: draft.reviewNote,
  });
  const [check, setCheck] = useState<Check | null>(null);
  const [specText, setSpecText] = useState("");
  const revision = useRef(draft.revision);
  const readOnly = !canEdit;

  const groups: CatalogGroup[] = useMemo(
    () =>
      catalog.groups.map((g) => ({
        ref: g.ref,
        title: g.ref === "registry" ? t("Встроенные") : g.title,
        subtitle: g.subtitle,
        tools: g.tools.map((x) => ({
          key: x.key,
          risk: x.riskClass,
          note: x.description,
          locked: x.locked,
          autoAttach: x.autoAttach,
        })),
      })),
    [catalog, t],
  );
  const env: BuilderEnv = { agentId: summary.id, catalog: groups, models: catalog.models, roles: catalog.roles, agents: catalog.agents ?? [], readOnly, idLocked: true };
  const riskOf = useCallback((k: string) => groups.flatMap((g) => g.tools).find((x) => x.key === k)?.risk ?? null, [groups]);
  const lockedKeys = useMemo(
    () => new Set(groups.flatMap((g) => g.tools).filter((x) => x.locked).map((x) => x.key)),
    [groups],
  );

  const refreshChecks = useCallback(async () => {
    const id = encodeURIComponent(summary.id);
    const [c, s] = await Promise.all([api<Check>(`/admin/agents/${id}/draft/validate`, { method: "POST", body: {} }), api<string | { text: string }>(`/admin/agents/${id}/draft/spec`).catch(() => "")]);
    if (c.revision !== undefined && c.revision !== revision.current) return;
    setCheck(c);
    setSpecText(typeof s === "string" ? s : JSON.stringify(s, null, 2));
  }, [summary.id]);
  useEffect(() => {
    void refreshChecks().catch(() => undefined);
  }, [refreshChecks]);

  // Auto-save: 1 s after the last edit; edits made while saving wait for the next cycle.
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (readOnly || save.kind === "conflict") return;
    setSave({ kind: "dirty" });
    if (pending.current) clearTimeout(pending.current);
    pending.current = setTimeout(() => {
      void (async () => {
        setSave({ kind: "saving" });
        try {
          const d = await api<DraftView>(`/admin/agents/${encodeURIComponent(summary.id)}/draft`, { method: "PUT", body: draftBody(methods.getValues(), revision.current) });
          revision.current = d.revision;
          setState({ state: d.state, submittedBy: d.submittedBy, note: d.note, reviewNote: d.reviewNote });
          setSave({ kind: "saved", at: d.updatedAt });
          await refreshChecks();
        } catch (e) {
          if (e instanceof ApiError && e.code === "draft_conflict") setSave({ kind: "conflict", by: t("другой автор") });
          else setSave({ kind: "error", text: e instanceof ApiError ? e.message : t("Не удалось сохранить") });
        }
      })();
    }, 1000);
    return () => {
      if (pending.current) clearTimeout(pending.current);
    };
  }, [JSON.stringify(form)]);

  const clientErrors = flattenErrors(methods.formState.errors).map((i) => ({ ...i, message: t(i.message) }));
  const serverErrors = (check?.errors ?? []).map((i) => ({ path: i.path, message: ru(i.message, t) }));
  const errors: Issue[] = [...clientErrors, ...serverErrors.filter((s) => !clientErrors.some((c) => c.path === s.path))];
  const connected = new Set(form.tools.map((x) => shortName(x.key)));
  const warnings: Issue[] = mentions(form.instructions ?? "")
    .filter((m) => !connected.has(m))
    .map((m) => ({ path: "instructions", message: t("Инструмент /{x} упомянут, но не подключён", { x: m }) }));
  const states = sectionStates(errors, warnings);
  const dangers = useMemo(() => dangersOf(base, form, riskOf, t, lockedKeys), [base, form, riskOf, t, lockedKeys]);
  const changes = useMemo(() => (base ? formChanges(base, form, t) : []), [base, form, t]);
  const texts = [
    ...(form.instructions !== (base?.instructions ?? "") ? [{ label: t("Инструкции"), before: base?.instructions ?? "", after: form.instructions }] : []),
    ...form.skills.flatMap((s) => {
      const p = base?.skills.find((x) => x.name === s.name);
      return (p?.text ?? "") !== s.text ? [{ label: t("Навык {name}", { name: s.name }), before: p?.text ?? "", after: s.text }] : [];
    }),
  ];
  const View = SECTION_VIEW[active];
  const nextVersion = (summary.versions[0]?.version ?? 0) + 1;
  const inReview = state.state === "review";
  const iSubmitted = state.submittedBy === me || (inReview && draft.updatedBy === me);
  const job = form.capabilities.canCreateWatch;
  const requiresReview = job
    ? !canPublish || check?.revision !== revision.current || check?.requiresReview !== false
    : dangers.length > 0;
  const busy = save.kind === "saving" || save.kind === "dirty";
  const sectionErrors = errors.filter((e) => sectionOf(e.path) === active);

  const doPublish = async (note: string) => {
    try {
      const r = await api<{ state: "published"; version: number } | { state: "review" }>(`/admin/agents/${encodeURIComponent(summary.id)}/draft/${canPublish ? "publish" : "submit-job"}`, {
        method: "POST",
        body: { note: note || undefined, revision: revision.current },
      });
      if (r.state === "review") {
        setState({ state: "review", submittedBy: me, note, reviewNote: null });
        setMsg({ tone: "ok", text: t("Черновик отправлен на проверку. Его может опубликовать другой пользователь с правом публикации.") });
      } else {
        setMsg({ tone: "ok", text: t("Опубликована v{version}.", { version: r.version }) });
        await reload();
      }
    } catch (e) {
      if (e instanceof ApiError && e.code === "draft_conflict") throw new Error(t("Черновик изменился, пока вы его смотрели. Обновите страницу."), { cause: e });
      throw new Error(e instanceof ApiError ? e.message : t("Не удалось опубликовать"), { cause: e });
    }
  };

  return (
    <BuilderContext.Provider value={env}>
      <FormProvider {...methods}>
        <BuilderShell
          title={t("Агент: {title}", { title: form.title || t("без названия") })}
          onBack={() => navigate("/agents")}
          hidden={HIDDEN}
          badges={
            <>
              {readOnly ? <Badge testId="readonly-badge">{t("только просмотр")}</Badge> : null}
              {inReview ? (
                <Badge tone="warn" testId="review-badge">
                  {state.submittedBy ? t("на проверке · отправил {name}", { name: state.submittedBy }) : t("на проверке")}
                </Badge>
              ) : null}
              <Badge testId="draft-state">{summary.currentVersion ? t("черновик · действует v{version}", { version: summary.currentVersion }) : t("черновик · ещё не опубликован")}</Badge>
            </>
          }
          states={states}
          counts={{ tools: form.tools.length, starters: form.starters.length }}
          active={active}
          onSelect={setActive}
          panel={
            <PanelTabs
              value={tab}
              onChange={setTab}
              tabs={[
                ...(readOnly ? [] : [{ key: "assist", label: t("Помощник"), keep: true, content: <AssistantPanel agentId={summary.id} issues={[...errors, ...warnings]} /> }]),
                { key: "check", label: t("Проверка"), content: <CheckPanel errors={errors} warnings={warnings} onGo={(p) => setActive(sectionOf(p))} /> },
                { key: "diff", label: t("Отличия"), content: <DiffView baseVersion={summary.currentVersion} dangers={dangers} changes={changes} texts={texts} /> },
                {
                  key: "spec",
                  label: t("Спека"),
                  content: (
                    <pre className="overflow-x-auto rounded-xl bg-muted/60 p-4 font-mono text-[14px] leading-5" data-testid="spec-text">
                      {specText || JSON.stringify(toSpec(form, { tenant: "-", version: nextVersion, createdBy: form.owner }), null, 2)}
                    </pre>
                  ),
                },
              ]}
            />
          }
          bar={
            <>
              <SaveLine save={save} onReload={() => void reload()} />
              {msg ? (
                <span className={msg.tone === "ok" ? "text-sm text-emerald-200" : "text-sm text-destructive"} data-testid="builder-msg">
                  {msg.text}
                </span>
              ) : null}
              <span className="flex-1" />
              {inReview && !iSubmitted && canPublish ? (
                <>
                  <Button variant="destructive" onClick={() => setRejecting(true)} data-testid="review-reject">
                    {t("Отклонить")}
                  </Button>
                  <Button onClick={() => void doPublish("").catch((e: Error) => setMsg({ tone: "bad", text: e.message }))} disabled={busy || errors.length > 0} data-testid="review-approve">
                    {t("Одобрить и опубликовать")}
                  </Button>
                </>
              ) : (canPublish || job) && !readOnly ? (
                <Button onClick={() => setPublish(true)} disabled={busy || errors.length > 0 || save.kind === "conflict" || inReview || (job && check?.revision !== revision.current)} data-testid="publish-open">
                  {inReview ? t("Ждёт проверки") : requiresReview ? t("Отправить на проверку") : t("Опубликовать")}
                </Button>
              ) : null}
            </>
          }
        >
          {state.state === "draft" && state.reviewNote ? (
            <div className="mb-5">
              <Notice tone="bad" testId="review-note">
                {t("Проверяющий отклонил черновик: {reason}", { reason: state.reviewNote })}
              </Notice>
            </div>
          ) : null}
          {sectionErrors.length ? (
            <div className="mb-5">
              <Notice tone="bad" testId="section-errors">
                {sectionErrors.map((e) => e.message).join("; ")}
              </Notice>
            </div>
          ) : null}
          <View />
          {active === "basics" ? <Versions summary={summary} canPublish={canPublish} onRollback={setRollback} /> : null}
        </BuilderShell>
        <PublishDialog review={requiresReview} open={publish} onOpenChange={setPublish} dangers={dangers} nextVersion={nextVersion} onSubmit={doPublish} />
        {rejecting ? (
          <Confirm
            title={t("Отклонить черновик?")}
            object={t("{title} · отправил {name}", { title: summary.title, name: state.submittedBy ?? "—" })}
            consequences={t("Черновик вернётся автору с вашей причиной; действующая версия не меняется.")}
            action={t("Отклонить")}
            onClose={() => setRejecting(false)}
            onConfirm={async (reason) => {
              await api(`/admin/agents/${encodeURIComponent(summary.id)}/draft/reject`, { method: "POST", body: { reason } });
              await reload();
            }}
          />
        ) : null}
        {rollback !== null ? (
          <Confirm
            title={t("Включить v{version}?", { version: rollback })}
            object={summary.title}
            consequences={t("Новые запуски сразу пойдут на выбранную версию; черновик не меняется. Укажите причину — она попадёт в журнал.")}
            action={t("Включить")}
            onClose={() => setRollback(null)}
            onConfirm={async (reason) => {
              await api(`/admin/agents/${encodeURIComponent(summary.id)}/rollback`, { method: "POST", body: { version: rollback, reason } });
              await reload();
            }}
          />
        ) : null}
      </FormProvider>
    </BuilderContext.Provider>
  );
}

function SaveLine({ save, onReload }: { save: SaveState; onReload: () => void }) {
  const t = useT();
  if (save.kind === "conflict")
    return (
      <span className="flex items-center gap-3 text-sm text-destructive" data-testid="save-conflict">
        {t("Черновик изменил другой автор — ваши последние правки не сохранены.")}
        <Button variant="outline" className="px-3 py-1 text-xs" onClick={onReload} data-testid="save-reload">
          {t("Загрузить его версию")}
        </Button>
      </span>
    );
  return (
    <span className={save.kind === "error" ? "text-sm text-destructive" : "text-sm text-muted-foreground"} data-testid="saved-at" data-state={save.kind}>
      {save.kind === "saved" ? t("Черновик сохранён {at}", { at: fmt(save.at) }) : save.kind === "error" ? save.text : t("Сохраняется…")}
    </span>
  );
}

function CheckPanel({ errors, warnings, onGo }: { errors: Issue[]; warnings: Issue[]; onGo: (path: string) => void }) {
  const t = useT();
  const label = (p: string) => {
    const s = SECTIONS.find((x) => x.key === sectionOf(p));
    return s ? t(s.label) : undefined;
  };
  if (!errors.length && !warnings.length)
    return (
      <p className="text-sm text-emerald-200" data-testid="check-ok">
        {t("Черновик проходит проверку — его можно публиковать.")}
      </p>
    );
  return (
    <div className="space-y-4" data-testid="check-list">
      {[
        { items: errors, tone: "text-destructive", title: t("Ошибки — публикация недоступна"), tid: "check-error" },
        { items: warnings, tone: "text-amber-200", title: t("Предупреждения"), tid: "check-warning" },
      ]
        .filter((g) => g.items.length)
        .map((g) => (
          <section key={g.tid}>
            <p className="mb-2 text-sm font-medium">{g.title}</p>
            <ul className="space-y-1.5">
              {g.items.map((i, n) => (
                <li key={n}>
                  <button type="button" onClick={() => onGo(i.path)} className={`text-left text-sm ${g.tone} hover:underline`} data-testid={g.tid}>
                    {label(i.path)}: {i.message}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ))}
    </div>
  );
}

function Versions({ summary, canPublish, onRollback }: { summary: Summary; canPublish: boolean; onRollback: (v: number) => void }) {
  const t = useT();
  if (!summary.versions.length) return null;
  return (
    <div className="mt-8">
      <p className="mb-2 text-sm font-medium">{t("Версии")}</p>
      <ul className="overflow-hidden rounded-2xl border border-border bg-card" data-testid="versions">
        {summary.versions.map((v) => (
          <li key={v.version} className="flex items-center gap-3 border-b border-border px-5 py-3 last:border-b-0" data-testid="version-row">
            <span className="w-8 text-sm font-medium">v{v.version}</span>
            <span className="flex-1 truncate text-sm text-muted-foreground">
              {fmt(v.createdAt)} · {v.uploadedBy}
            </span>
            {v.version === summary.currentVersion ? (
              <Badge tone="ok">{t("действует")}</Badge>
            ) : canPublish ? (
              <Button variant="ghost" className="px-3 py-1 text-xs" onClick={() => onRollback(v.version)} data-testid="version-rollback">
                {t("Включить")}
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}
