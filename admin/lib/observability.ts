/** Observability types and pure helpers for the admin console (Tier 1 metadata). */

export interface AgentRunView {
  runId: string;
  tenant: string;
  userId: number | null;
  userRef: string;
  userEmail: string | null;
  userName: string | null;
  departmentId: number | null;
  agentId: string;
  agentVersion: number;
  kind: string | null;
  parentRunId: string | null;
  spaceId: string | null;
  threadId: string | null;
  conversationId: string | null;
  modelProvider: string | null;
  modelId: string | null;
  status: string;
  errorCode: string | null;
  reason: string | null;
  steps: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  durationMs: number | null;
  startedAt: string | null;
  completedAt: string | null;
  updatedAt: string;
  liveStatus?: string;
  stale?: boolean;
}

export interface AgentRunEventView {
  eventId: string;
  seq: number;
  type: string;
  at: string;
  tool: string | null;
  toolCallId: string | null;
  outcome: string | null;
  errorCode: string | null;
  durationMs: number | null;
  requestId: string | null;
  policy: string | null;
  decision: string | null;
  decidedBy: string | null;
  decidedByUserId: string | null;
  turn: number | null;
  steps: number | null;
  usage: {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
  } | null;
  artifactPath: string | null;
}

export interface GrantedToolView {
  name: string;
  riskClass?: string | null;
  approval?: string;
}

export interface RunDetailResponse {
  run: AgentRunView;
  events: AgentRunEventView[];
  children: AgentRunView[];
  grantedTools: GrantedToolView[];
}

export interface UsageModelRow {
  agentId: string;
  modelProvider: string | null;
  modelId: string | null;
  runsCount: number;
  turnsCount: number;
  toolCallsCount: number;
  deniedCount: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export interface UserUsageResponse {
  summary: {
    runsCount: number;
    turnsCount: number;
    toolCallsCount: number;
    deniedCount: number;
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
  };
  byModel: UsageModelRow[];
  daily: (UsageModelRow & { day: string; spaceId: string | null })[];
}

export interface AgentWatchView {
  watchId: string;
  agentId: string;
  agentVersion: number;
  status: string;
  checks: number;
  reason: string | null;
  expiresAt: string | null;
  createdAt: string;
  completedAt: string | null;
}

export type SpaceSummaryView =
  | { status: "unavailable" }
  | {
      status: "ok";
      spaceId: string;
      usedBytes: number;
      maxBytes: number;
      fileCount: number;
      artifactCount: number;
      activeGrantCount: number;
    };

export interface AuditRecordView {
  id: string;
  at: string;
  actor: string;
  action: string;
  subjectType: string;
  subjectId: string;
  reason: string | null;
  details: Record<string, unknown>;
}

export type AgentTelemetryPeriod = "" | "24h" | "7d" | "30d" | "custom";

export interface AgentTelemetryFilters {
  user?: string;
  period: AgentTelemetryPeriod;
  from?: string;
  to?: string;
  status?: string;
  kind?: string;
  spaceId?: string;
  version?: string;
}

export interface AgentUsageSummary {
  runsCount: number;
  runningCount: number;
  completedCount: number;
  failedCount: number;
  cancelledCount: number;
  turnsCount: number;
  toolCallsCount: number;
  deniedCount: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  avgDurationMs: number | null;
}

export interface AgentUsageModelRow {
  modelProvider: string | null;
  modelId: string | null;
  runsCount: number;
  failedCount: number;
  turnsCount: number;
  toolCallsCount: number;
  deniedCount: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export interface AgentUsageUserRow {
  userId: number | null;
  userRef: string;
  userEmail: string | null;
  userName: string | null;
  runsCount: number;
  failedCount: number;
  totalTokens: number;
  lastStartedAt: string | null;
}

export interface AgentUsageDailyRow {
  day: string;
  runsCount: number;
  failedCount: number;
  totalTokens: number;
}

export interface AgentUsageResponse {
  summary: AgentUsageSummary;
  byModel: AgentUsageModelRow[];
  byUser: AgentUsageUserRow[];
  daily: AgentUsageDailyRow[];
}

export function periodDateRange(
  period: Exclude<AgentTelemetryPeriod, "custom">,
  now = new Date(),
): { from?: string; to?: string } {
  if (!period) return {};
  if (period === "24h") {
    return { from: new Date(now.getTime() - 86_400_000).toISOString() };
  }
  const days = period === "7d" ? 7 : 30;
  return {
    from: new Date(now.getTime() - days * 86_400_000).toISOString().slice(0, 10),
  };
}

export function formatSuccessRate(completed: number, failed: number): string {
  const total = completed + failed;
  if (total <= 0) return "—";
  return `${Math.round((completed / total) * 100)}%`;
}

export function buildAgentTelemetryQuery(
  filters: AgentTelemetryFilters,
  now = new Date(),
): Record<string, string> {
  const out: Record<string, string> = {};
  const user = filters.user?.trim();
  if (user) out.user = user;
  if (filters.status) out.status = filters.status;
  if (filters.kind) out.kind = filters.kind;
  const spaceId = filters.spaceId?.trim();
  if (spaceId) out.spaceId = spaceId;
  const version = filters.version?.trim();
  if (version) out.version = version;

  if (filters.period === "custom") {
    const from = filters.from?.trim();
    const to = filters.to?.trim();
    if (from) out.from = from;
    if (to) out.to = to;
  } else {
    const range = periodDateRange(filters.period, now);
    if (range.from) out.from = range.from;
    if (range.to) out.to = range.to;
  }
  return out;
}

export type Tone = "ok" | "warn" | "bad" | "muted";

export function runStatusMeta(status: string): { label: string; tone: Tone } {
  switch (status) {
    case "completed":
      return { label: "завершён", tone: "ok" };
    case "running":
      return { label: "идёт", tone: "warn" };
    case "cancelled":
      return { label: "остановлен", tone: "muted" };
    case "failed":
    case "limit_exceeded":
    case "timed_out":
      return { label: "ошибка", tone: "bad" };
    default:
      return { label: status, tone: "muted" };
  }
}

export function eventOutcomeTone(outcome: string | null): Tone {
  if (outcome === "ok" || outcome === "approved") return "ok";
  if (outcome === "rejected" || outcome === "denied" || outcome === "failed") return "bad";
  return "muted";
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatDuration(ms: number | null | undefined, locale = "ru-RU"): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return "—";
  const part = (n: number, unit: string) => n.toLocaleString(locale, { style: "unit", unit, unitDisplay: "short" });
  const ru = locale.startsWith("ru");
  if (ms < 1000) return ru ? `${ms} мс` : part(ms, "millisecond");
  const sec = Math.round(ms / 1000);
  if (sec < 60) return ru ? `${sec} с` : part(sec, "second");
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  if (ru) return rem ? `${min} м ${rem} с` : `${min} м`;
  return rem ? `${part(min, "minute")} ${part(rem, "second")}` : part(min, "minute");
}

export function formatTokens(n: number | null | undefined, locale = "ru-RU"): string {
  return Number(n ?? 0).toLocaleString(locale);
}
