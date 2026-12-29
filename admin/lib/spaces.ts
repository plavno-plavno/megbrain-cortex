/** Types and pure helpers for the "Spaces" section in the admin console. */

export type SpaceStatus = "active" | "archived";
export type SpaceRole = "owner" | "editor" | "viewer";

export interface SpaceOwnerSummary {
  id: number;
  ref: string;
  email: string;
  name: string | null;
}

export interface AdminSpaceSummary {
  id: string;
  slug: string;
  title: string;
  description: string;
  status: SpaceStatus;
  orphaned: boolean;
  quotaBytes: number;
  owner: SpaceOwnerSummary;
  memberCount: number;
  agentCount: number;
  connectionCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface AdminSpaceMemberView {
  userId: number;
  ref: string;
  email: string;
  name: string | null;
  active: boolean;
  role: SpaceRole;
  addedBy: string;
  addedAt: string;
}

export interface AdminSpaceAgentView {
  agentId: string;
  title: string;
  status: string;
  currentVersion: number | null;
  addedBy: string;
  addedAt: string;
}

export interface AdminSpaceConnectionView {
  connectionId: string;
  title: string;
  kind: string;
  status: string;
  allowedTools: string[] | null;
  addedBy: string;
  addedAt: string;
}

export interface AdminSpaceCard {
  id: string;
  tenant: string;
  slug: string;
  title: string;
  description: string;
  status: SpaceStatus;
  orphaned: boolean;
  quotaBytes: number;
  role: SpaceRole | null;
  owner: SpaceOwnerSummary;
  members: AdminSpaceMemberView[];
  agents: AdminSpaceAgentView[];
  connections: AdminSpaceConnectionView[];
  createdAt: string;
  updatedAt: string;
}

export function formatQuotaBytes(bytes: number, t: (unit: string) => string = (unit) => unit): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return `0 ${t("Б")}`;
  const units = ["Б", "КБ", "МБ", "ГБ", "ТБ"];
  let value = bytes;
  let unitIdx = 0;
  while (value >= 1024 && unitIdx < units.length - 1) {
    value /= 1024;
    unitIdx++;
  }
  const rounded = unitIdx === 0 || value >= 10 ? Math.round(value) : Math.round(value * 10) / 10;
  return `${rounded} ${t(units[unitIdx])}`;
}

export function spaceStatusMeta(status: SpaceStatus): { label: string; tone: "ok" | "muted" } {
  return status === "active"
    ? { label: "активно", tone: "ok" }
    : { label: "в архиве", tone: "muted" };
}

export function spaceRoleLabel(role: SpaceRole): string {
  switch (role) {
    case "owner":
      return "владелец";
    case "editor":
      return "редактор";
    case "viewer":
      return "наблюдатель";
  }
}

export function buildSpaceQuery(filters: {
  q?: string;
  status?: "" | SpaceStatus;
  orphaned?: "" | "true" | "false";
  page?: number;
  limit?: number;
}): Record<string, string | number | undefined> {
  return {
    q: filters.q?.trim() || undefined,
    status: filters.status || undefined,
    orphaned: filters.orphaned || undefined,
    page: filters.page ?? 1,
    limit: filters.limit ?? 25,
  };
}
