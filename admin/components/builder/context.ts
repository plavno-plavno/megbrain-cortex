"use client";

import { createContext, useContext } from "react";
import type { CatalogGroup, MockAgent } from "@/lib/builder/fixture";
import type { Risk } from "@/lib/builder/model";

/** Данные вокруг формы: каталог инструментов, модели, роли; в макете — ещё разделы следующих этапов. */
export interface BuilderEnv {
  agentId?: string;
  catalog: CatalogGroup[];
  models: { provider: string; id: string; label: string; hint: string }[];
  roles: { id: string; label: string }[];
  /** Опубликованные действующие агенты, которых этот агент может запускать (группа «Агенты»). */
  agents?: { id: string; title: string; description: string }[];
  readOnly: boolean;
  /** Идентификатор нельзя менять после первой публикации. */
  idLocked: boolean;
  mock?: MockAgent;
}

export const BuilderContext = createContext<BuilderEnv | null>(null);

export function useBuilder(): BuilderEnv & { riskOf: (key: string) => Risk | null } {
  const env = useContext(BuilderContext);
  if (!env) throw new Error("BuilderContext is missing");
  const all = env.catalog.flatMap((g) => g.tools);
  return { ...env, riskOf: (key) => all.find((t) => t.key === key)?.risk ?? null };
}
