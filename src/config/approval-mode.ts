import { APPROVAL_MODES, type ApprovalMode } from '../server/protocol.js'

export const DEFAULT_APPROVAL_MODE = 'auto-safe' satisfies ApprovalMode

export function isApprovalMode(value: unknown): value is ApprovalMode {
  return APPROVAL_MODES.some(mode => mode === value)
}

// Config validation rejects unknown values. Keep old snapshots and missing modes
// from falling through the pipeline without a risk check.
export function resolveApprovalMode(value: unknown): ApprovalMode {
  return isApprovalMode(value) ? value : DEFAULT_APPROVAL_MODE
}
