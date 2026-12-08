import { combineApproval, type ApprovalPolicy } from '@megabrain/contracts';
import type { RiskClass } from '@megabrain/contracts/cortex';

/** Политика по умолчанию от класса риска: «чтение» — `never`, остальные — `always` (design, решение 9а). */
export const defaultApproval = (risk: RiskClass): ApprovalPolicy =>
  risk === 'read' ? 'never' : 'always';

/**
 * Итоговая политика инструмента в правах запуска: спека может ужесточить политику класса, но не ослабить.
 * Сочетание — общей функцией `combineApproval` из contracts.
 */
export const grantedApproval = (
  risk: RiskClass,
  spec?: ApprovalPolicy,
): ApprovalPolicy =>
  spec === undefined
    ? defaultApproval(risk)
    : combineApproval(spec, defaultApproval(risk));
