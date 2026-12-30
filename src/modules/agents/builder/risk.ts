import {
  durationToMs,
  specTools,
  type AgentSpec,
  type ApprovalPolicy,
} from '@megabrain/contracts';
import type { RiskClass } from '@megabrain/contracts/cortex';
import {
  agentRunPermission,
  hasGrant,
  toolPermission,
} from '@modules/authz/permission';
import { PLATFORM_CLIENT_FACING_TOOL_KEY_SET } from '@modules/tools/platform-tools';

/**
 * "Became riskier" (design agent-builder, decision 4): pure function over two specs and run access.
 * `model_changed` is informational only and does not increase risk.
 */
export type RiskCode =
  | 'tool_added'
  | 'approval_weakened'
  | 'limit_raised'
  | 'access_widened'
  | 'capability_added'
  | 'model_changed';

export interface RiskChange {
  code: RiskCode;
  /** Whether it increases risk: `false` only for `model_changed`. */
  raises: boolean;
  path: string;
  tool?: string;
  from?: unknown;
  to?: unknown;
}

/** Policy strictness: moving to a less strict one counts as weakening. */
const STRICTNESS: Record<ApprovalPolicy, number> = {
  never: 0,
  steered: 1,
  auto: 1,
  once: 2,
  always: 3,
};
export const approvalWeakened = (from: ApprovalPolicy, to: ApprovalPolicy) =>
  STRICTNESS[to] < STRICTNESS[from];

export interface Side {
  spec: AgentSpec;
  /** Roles allowed to run the agent. */
  run: readonly string[];
}

export function riskDelta(
  prev: Side | null,
  next: Side,
  classOf: (toolKey: string) => RiskClass | null,
  lockedPlatformTools: ReadonlySet<string> = PLATFORM_CLIENT_FACING_TOOL_KEY_SET,
): RiskChange[] {
  const out: RiskChange[] = [];
  const before = new Map(
    (prev ? specTools(prev.spec) : []).map((t) => [t.key, t.approval]),
  );
  for (const t of specTools(next.spec)) {
    if (
      lockedPlatformTools.has(t.key) ||
      lockedPlatformTools.has(`registry:${t.key}`)
    ) {
      continue;
    }
    const was = before.get(t.key);
    if (was === undefined) {
      const cls = classOf(t.key);
      if (cls !== 'read')
        out.push({
          code: 'tool_added',
          raises: true,
          path: 'tools',
          tool: t.key,
          to: cls,
        });
    } else if (approvalWeakened(was, t.approval)) {
      out.push({
        code: 'approval_weakened',
        raises: true,
        path: 'tools',
        tool: t.key,
        from: was,
        to: t.approval,
      });
    }
  }
  // Capabilities: observations and running other agents (builder concept 5.5).
  if (
    next.spec.capabilities.canCreateWatch &&
    !prev?.spec.capabilities.canCreateWatch
  )
    out.push({
      code: 'capability_added',
      raises: true,
      path: 'capabilities.canCreateWatch',
      to: true,
    });
  const ran = new Set(prev?.spec.capabilities.canRunAgents ?? []);
  const newRuns = next.spec.capabilities.canRunAgents.filter(
    (a) => !ran.has(a),
  );
  if (newRuns.length)
    out.push({
      code: 'capability_added',
      raises: true,
      path: 'capabilities.canRunAgents',
      to: newRuns,
    });
  if (!prev) return out;
  const p = prev.spec.limits;
  const n = next.spec.limits;
  for (const k of ['maxSteps', 'maxTokens'] as const)
    if (n[k] > p[k])
      out.push({
        code: 'limit_raised',
        raises: true,
        path: `limits.${k}`,
        from: p[k],
        to: n[k],
      });
  if (durationToMs(n.timeout) > durationToMs(p.timeout))
    out.push({
      code: 'limit_raised',
      raises: true,
      path: 'limits.timeout',
      from: p.timeout,
      to: n.timeout,
    });
  const added = next.run.filter((r) => !prev.run.includes(r));
  if (added.length)
    out.push({
      code: 'access_widened',
      raises: true,
      path: 'access.run',
      to: added,
    });
  if (
    prev.spec.model.provider !== next.spec.model.provider ||
    prev.spec.model.id !== next.spec.model.id
  )
    out.push({
      code: 'model_changed',
      raises: false,
      path: 'model',
      from: `${prev.spec.model.provider}/${prev.spec.model.id}`,
      to: `${next.spec.model.provider}/${next.spec.model.id}`,
    });
  return out;
}

export const raisesRisk = (changes: readonly RiskChange[]) =>
  changes.some((c) => c.raises);

/** A Job executor may use only its author's existing access. Publishing never
 * grants access to new roles, delegates to agents or relaxes a write policy. */
export function jobWithinGrants(
  next: Side,
  existingRoles: readonly string[],
  risks: readonly RiskChange[],
  grants: readonly string[],
  classOf: (key: string) => RiskClass | null,
): boolean {
  const { spec, run } = next;
  if (
    !spec.capabilities.canCreateWatch ||
    spec.capabilities.canRunAgents.length ||
    spec.subagents.length ||
    !hasGrant(grants, agentRunPermission(spec.id)) ||
    !run.length ||
    run.some((role) => !existingRoles.includes(role)) ||
    existingRoles.some((role) => !run.includes(role))
  )
    return false;

  if (
    risks.some(
      (change) =>
        change.raises &&
        change.code !== 'tool_added' &&
        !(
          change.code === 'capability_added' &&
          change.path === 'capabilities.canCreateWatch'
        ),
    )
  )
    return false;

  return specTools(spec).every(({ key, approval }) => {
    const risk = classOf(key);
    return (
      (risk === 'read' || (risk === 'write' && approval === 'always')) &&
      hasGrant(grants, toolPermission(key))
    );
  });
}
