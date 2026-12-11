import { combineApproval, type ApprovalPolicy } from '@megabrain/contracts';
import type { RiskClass } from '@megabrain/contracts/cortex';

/** Default policy by risk class: "read" — `never`, others — `always` (design, decision 9a). */
export const defaultApproval = (risk: RiskClass): ApprovalPolicy =>
  risk === 'read' ? 'never' : 'always';

/**
 * Final tool policy in launch permissions: the spec can tighten the class policy, but not weaken it.
 * Combined using the shared `combineApproval` function from contracts.
 */
export const grantedApproval = (
  risk: RiskClass,
  spec?: ApprovalPolicy,
): ApprovalPolicy =>
  spec === undefined
    ? defaultApproval(risk)
    : combineApproval(spec, defaultApproval(risk));
