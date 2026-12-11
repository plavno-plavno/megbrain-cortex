"use client";

import { createContext, useContext } from "react";
import type { CatalogGroup, MockAgent } from "@/lib/builder/fixture";
import type { Risk } from "@/lib/builder/model";

/** Supporting form data: tool catalog, models, roles; in the mockup, also sections for upcoming stages. */
export interface BuilderEnv {
  agentId?: string;
  catalog: CatalogGroup[];
  models: { provider: string; id: string; label: string; hint: string }[];
  roles: { id: string; label: string }[];
  /** Published active agents that this agent can invoke ("Agents" group). */
  agents?: { id: string; title: string; description: string }[];
  readOnly: boolean;
  /** Identifier cannot be changed after the first publication. */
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
