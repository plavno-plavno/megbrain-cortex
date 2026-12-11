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
  /** Path from root: "Moscow / Sales". */
  path: string;
}

/** Flat list from API → tree traversal order with depth and path (children under parent, by name). */
export function ordered(nodes: DepartmentNode[]): DepartmentLine[] {
  const ids = new Set(nodes.map((n) => n.id));
  const kids = new Map<number | null, DepartmentNode[]>();
  for (const n of nodes) {
    // Parent is hidden (archived) — display the node at the root so it is not lost.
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

/** Department tree (excluding archived) in traversal order. */
export function useDepartments(enabled = true) {
  const r = useOne<{ data: DepartmentNode[] }>(enabled ? "/admin/departments/tree" : null);
  return { lines: r.data ? ordered(r.data.data) : null, error: r.error, reload: r.reload };
}
