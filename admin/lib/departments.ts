"use client";

import { useOne } from "./use-list";

export interface DepartmentNode {
  id: number;
  name: string;
  parentId: number | null;
  source: "manual" | "directory";
  archived: boolean;
  users: number;
  usersTotal: number;
  roles: { id: number; name: string }[];
}

export interface DepartmentLine extends DepartmentNode {
  depth: number;
  /** Путь от корня: «Москва / Продажи». */
  path: string;
}

/** Плоский список из API → порядок обхода дерева с глубиной и путём (дети под родителем, по имени). */
export function ordered(nodes: DepartmentNode[]): DepartmentLine[] {
  const ids = new Set(nodes.map((n) => n.id));
  const kids = new Map<number | null, DepartmentNode[]>();
  for (const n of nodes) {
    // Родитель скрыт (архив) — узел показывается в корне, чтобы не потеряться.
    const p = n.parentId !== null && ids.has(n.parentId) ? n.parentId : null;
    kids.set(p, [...(kids.get(p) ?? []), n]);
  }
  const out: DepartmentLine[] = [];
  const walk = (parent: number | null, depth: number, prefix: string) => {
    for (const n of (kids.get(parent) ?? []).sort((a, b) => a.name.localeCompare(b.name))) {
      const path = prefix ? `${prefix} / ${n.name}` : n.name;
      out.push({ ...n, depth, path });
      walk(n.id, depth + 1, path);
    }
  };
  walk(null, 0, "");
  return out;
}

/** Дерево департаментов (без архивных) в порядке обхода. */
export function useDepartments(enabled = true) {
  const r = useOne<{ data: DepartmentNode[] }>(enabled ? "/admin/departments/tree" : null);
  return { lines: r.data ? ordered(r.data.data) : null, error: r.error, reload: r.reload };
}
