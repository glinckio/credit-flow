import { Role } from './enums.js';

/**
 * Permission catalogue. The backend checks these on every endpoint; the web
 * app only uses them to hide controls the user cannot use.
 */
export const Permission = {
  USER_MANAGE: 'user.manage',
  AUDIT_READ: 'audit.read',
  DASHBOARD_READ: 'dashboard.read',
  CUSTOMER_READ: 'customer.read',
  CUSTOMER_WRITE: 'customer.write',
  APPLICATION_READ: 'application.read',
  /** Create, edit, submit, resume (send back to review). */
  APPLICATION_WRITE: 'application.write',
  APPLICATION_CANCEL: 'application.cancel',
  /** Take a review, register issues and reviews (pareceres). */
  APPLICATION_REVIEW: 'application.review',
  APPLICATION_ASSIGN: 'application.assign',
  APPLICATION_REOPEN: 'application.reopen',
  /** Record the final human credit decision. */
  APPLICATION_DECIDE: 'application.decide',
  DOCUMENT_READ: 'document.read',
  DOCUMENT_UPLOAD: 'document.upload',
  DOCUMENT_VALIDATE: 'document.validate',
  /** Read AI-assisted analyses (support reports). Operators only with the decide grant. */
  AI_ANALYSIS_READ: 'ai_analysis.read',
  /** Request a manual reprocessing of the AI analysis (assignee only, checked in the service). */
  AI_ANALYSIS_REQUEST: 'ai_analysis.request',
  /** Aggregated cost and quality of the AI analyses (no extracted content). Admin only. */
  AI_ANALYSIS_METRICS: 'ai_analysis.metrics',
  /** Agentic Operations (ADR-0013): view agents, requests, traces and findings. Admin only. */
  AGENT_OPS_READ: 'agent_ops.read',
  /** Ask the orchestrator for an analysis (paid model calls) and cancel it. Admin only. */
  AGENT_OPS_REQUEST: 'agent_ops.request',
  /** Approve, reject or defer agent recommendations (never authorizes implementation). Admin only. */
  AGENT_OPS_REVIEW: 'agent_ops.review',
  /**
   * Authorize the IMPLEMENTATION of an approved recommendation (Phase 5), a step
   * separate from approving it. Executes nothing; never authorizes merge or deploy.
   */
  AGENT_OPS_AUTHORIZE_IMPLEMENTATION: 'agent_ops.authorize_implementation',
  /**
   * Start the implementation of an AUTHORIZED proposal (Phase 6): an agent edits an
   * isolated copy, checks run in a network-less sandbox, the result is a LOCAL branch.
   * Never pushes, merges or deploys.
   */
  AGENT_OPS_EXECUTE_IMPLEMENTATION: 'agent_ops.execute_implementation',
} as const;
export type Permission = (typeof Permission)[keyof typeof Permission];

const P = Permission;

/**
 * Static role → permission matrix (plan, section 5).
 * APPLICATION_DECIDE is intentionally absent here: see `effectivePermissions`.
 */
export const ROLE_PERMISSIONS: Readonly<Record<Role, readonly Permission[]>> = {
  [Role.ADMIN]: [
    P.USER_MANAGE,
    P.AUDIT_READ,
    P.DASHBOARD_READ,
    P.CUSTOMER_READ,
    P.CUSTOMER_WRITE,
    P.APPLICATION_READ,
    P.APPLICATION_WRITE,
    P.APPLICATION_CANCEL,
    P.APPLICATION_ASSIGN,
    P.APPLICATION_REOPEN,
    P.DOCUMENT_READ,
    P.DOCUMENT_UPLOAD,
    P.AI_ANALYSIS_READ,
    P.AI_ANALYSIS_METRICS,
    P.AGENT_OPS_READ,
    P.AGENT_OPS_REQUEST,
    P.AGENT_OPS_REVIEW,
    P.AGENT_OPS_AUTHORIZE_IMPLEMENTATION,
    P.AGENT_OPS_EXECUTE_IMPLEMENTATION,
  ],
  [Role.ANALYST]: [
    P.DASHBOARD_READ,
    P.CUSTOMER_READ,
    P.APPLICATION_READ,
    P.APPLICATION_REVIEW,
    P.DOCUMENT_READ,
    P.DOCUMENT_VALIDATE,
    P.AI_ANALYSIS_READ,
    P.AI_ANALYSIS_REQUEST,
  ],
  [Role.OPERATOR]: [
    P.DASHBOARD_READ,
    P.CUSTOMER_READ,
    P.CUSTOMER_WRITE,
    P.APPLICATION_READ,
    P.APPLICATION_WRITE,
    P.APPLICATION_CANCEL,
    P.DOCUMENT_READ,
    P.DOCUMENT_UPLOAD,
  ],
};

/** Only operators can receive the explicit `canDecide` grant (plan, decision 6.1). */
export function canReceiveDecideGrant(role: Role): boolean {
  return role === Role.OPERATOR;
}

/**
 * Permissions a user actually holds.
 * - ANALYST: always may decide.
 * - OPERATOR: may decide only with the explicit `canDecide` grant.
 * - ADMIN: never decides (segregation: who manages users does not decide credit).
 * - AI_ANALYSIS_READ follows the decide grant for operators.
 */
export function effectivePermissions(user: { role: Role; canDecide: boolean }): Permission[] {
  const base = [...ROLE_PERMISSIONS[user.role]];
  const decides =
    user.role === Role.ANALYST || (canReceiveDecideGrant(user.role) && user.canDecide);
  if (decides) base.push(P.APPLICATION_DECIDE);
  // Whoever may decide may read the AI support report that informs the decision (ADR-0011, 9).
  if (decides && !base.includes(P.AI_ANALYSIS_READ)) base.push(P.AI_ANALYSIS_READ);
  return base;
}

export function hasPermission(
  user: { role: Role; canDecide: boolean },
  permission: Permission,
): boolean {
  return effectivePermissions(user).includes(permission);
}
