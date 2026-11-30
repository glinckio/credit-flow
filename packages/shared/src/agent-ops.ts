import { isValidCnpj, isValidCpf } from './validators/cpf-cnpj.js';

/**
 * Agentic Operations (ADR-0013): an admin asks, in natural language, for an
 * analysis of the project. An orchestrator plans which specialist agents to
 * use, runs them with read-only tools and limits, and consolidates their
 * findings into a prioritized plan that humans approve, reject or defer.
 *
 * Analysis only: agents never change code, data or credit decisions.
 * Enum values mirror the Prisma enums (guarded by an integration test).
 */

type ValueOf<T> = T[keyof T];

export const AgentRequestStatus = {
  QUEUED: 'QUEUED',
  PLANNING: 'PLANNING',
  RUNNING: 'RUNNING',
  CONSOLIDATING: 'CONSOLIDATING',
  SUCCEEDED: 'SUCCEEDED',
  /** Finished with findings, but some task failed or hit a limit. */
  PARTIAL: 'PARTIAL',
  FAILED: 'FAILED',
  CANCELLED: 'CANCELLED',
} as const;
export type AgentRequestStatus = ValueOf<typeof AgentRequestStatus>;

/** Claimed by a worker: hold a lease that must be renewed (single source for every query). */
export const CLAIMED_AGENT_REQUEST_STATUSES = ['PLANNING', 'RUNNING', 'CONSOLIDATING'] as const;
/** Not finished: queued or claimed. */
export const ACTIVE_AGENT_REQUEST_STATUSES = ['QUEUED', ...CLAIMED_AGENT_REQUEST_STATUSES] as const;
export const isActiveAgentRequest = (s: AgentRequestStatus) =>
  (ACTIVE_AGENT_REQUEST_STATUSES as readonly AgentRequestStatus[]).includes(s);

export const AgentTaskStatus = {
  PENDING: 'PENDING',
  RUNNING: 'RUNNING',
  SUCCEEDED: 'SUCCEEDED',
  FAILED: 'FAILED',
  /** Not run: budget, deadline or cancellation reached before it started. */
  SKIPPED: 'SKIPPED',
  CANCELLED: 'CANCELLED',
} as const;
export type AgentTaskStatus = ValueOf<typeof AgentTaskStatus>;

export const AgentFindingSeverity = {
  CRITICAL: 'CRITICAL',
  HIGH: 'HIGH',
  MEDIUM: 'MEDIUM',
  LOW: 'LOW',
} as const;
export type AgentFindingSeverity = ValueOf<typeof AgentFindingSeverity>;

export const AgentFindingCategory = {
  ARCHITECTURE: 'ARCHITECTURE',
  SECURITY: 'SECURITY',
  PERFORMANCE: 'PERFORMANCE',
  QUALITY: 'QUALITY',
  TESTING: 'TESTING',
  OPERATIONS: 'OPERATIONS',
  DOCUMENTATION: 'DOCUMENTATION',
} as const;
export type AgentFindingCategory = ValueOf<typeof AgentFindingCategory>;

/**
 * Human decision on a recommendation. APPROVED means "agreed as a
 * recommendation" — it never authorizes implementation, merge or deploy.
 */
export const RecommendationDecision = {
  PENDING: 'PENDING',
  APPROVED: 'APPROVED',
  REJECTED: 'REJECTED',
  DEFERRED: 'DEFERRED',
} as const;
export type RecommendationDecision = ValueOf<typeof RecommendationDecision>;

/** ANALYSIS: admin request; FOLLOW_UP: "Investigar mais"; PROPOSAL: implementation proposal (Phase 5). */
export const AgentRequestPurpose = {
  ANALYSIS: 'ANALYSIS',
  FOLLOW_UP: 'FOLLOW_UP',
  PROPOSAL: 'PROPOSAL',
  /** Phase 6: implement an authorized proposal in a sandbox, on a local branch. */
  IMPLEMENTATION: 'IMPLEMENTATION',
} as const;
export type AgentRequestPurpose = ValueOf<typeof AgentRequestPurpose>;

/**
 * Implementation proposal (Phase 5). AUTHORIZED = "implementation authorized":
 * a separate human step from approving the recommendation. It executes
 * nothing; merge and deploy will always need their own authorizations.
 */
export const ImplementationProposalStatus = {
  PROPOSED: 'PROPOSED',
  AUTHORIZED: 'AUTHORIZED',
  DECLINED: 'DECLINED',
} as const;
export type ImplementationProposalStatus = ValueOf<typeof ImplementationProposalStatus>;

/** Phase 6 outcome. Never pushed, merged or deployed. */
export const ImplementationRunStatus = {
  QUEUED: 'QUEUED',
  RUNNING: 'RUNNING',
  /** Committed to a local branch and every check passed. */
  SUCCEEDED: 'SUCCEEDED',
  /** Committed to a local branch, but some check failed (kept for inspection). */
  CHECKS_FAILED: 'CHECKS_FAILED',
  /** The agent changed nothing (branch discarded). */
  NO_CHANGES: 'NO_CHANGES',
  FAILED: 'FAILED',
} as const;
export type ImplementationRunStatus = ValueOf<typeof ImplementationRunStatus>;

export const IMPLEMENTATION_RUN_STATUS_LABELS: Readonly<Record<ImplementationRunStatus, string>> = {
  QUEUED: 'Na fila',
  RUNNING: 'Implementando no sandbox',
  SUCCEEDED: 'Branch local pronto (verificações ok)',
  CHECKS_FAILED: 'Branch local com verificações falhando',
  NO_CHANGES: 'Nenhuma alteração',
  FAILED: 'Falhou',
};

export interface SandboxCheckView {
  name: string;
  ok: boolean;
  exitCode: number | null;
  durationMs: number;
  outputTail: string;
}

export interface AgentImplementationRunView {
  id: string;
  requestId: string;
  proposalId: string;
  status: ImplementationRunStatus;
  branch: string | null;
  baseCommit: string | null;
  commitSha: string | null;
  filesChanged: number;
  insertions: number;
  deletions: number;
  diffStat: string | null;
  patch: string | null;
  checks: SandboxCheckView[];
  errorCode: string | null;
  createdAt: string;
  finishedAt: string | null;
}

export interface ImplementationAvailabilityView {
  available: boolean;
  reason: string | null;
  sandboxImage: string;
}

export const PROPOSAL_STATUS_LABELS: Readonly<Record<ImplementationProposalStatus, string>> = {
  PROPOSED: 'Aguardando autorização',
  AUTHORIZED: 'Implementação autorizada',
  DECLINED: 'Implementação recusada',
};

export const PROPOSAL_LIMITS = {
  summaryMin: 40,
  text: 1000,
  maxFiles: 20,
  maxSteps: 15,
  maxTests: 15,
  maxRisks: 10,
  note: 500,
} as const;

export interface ImplementationPlan {
  files: Array<{ path: string; change: string; isNew: boolean }>;
  steps: string[];
  tests: string[];
  risks: string[];
  rollback: string;
  outOfScope: string[];
  effort: PlanEffort;
}

export interface AgentProposalView {
  id: string;
  requestId: string;
  findingId: string;
  finding: { ref: string; title: string; requestId: string; decision: RecommendationDecision };
  summary: string;
  plan: ImplementationPlan;
  status: ImplementationProposalStatus;
  decisionNote: string | null;
  decidedBy: { id: string; name: string } | null;
  decidedAt: string | null;
  createdAt: string;
  /** Latest implementation run of this proposal (Phase 6). */
  latestRun: {
    id: string;
    requestId: string;
    status: ImplementationRunStatus;
    branch: string | null;
  } | null;
}

export const AGENT_SEVERITY_LABELS: Readonly<Record<AgentFindingSeverity, string>> = {
  CRITICAL: 'Crítica',
  HIGH: 'Alta',
  MEDIUM: 'Média',
  LOW: 'Baixa',
};
export const AGENT_CATEGORY_LABELS: Readonly<Record<AgentFindingCategory, string>> = {
  ARCHITECTURE: 'Arquitetura',
  SECURITY: 'Segurança',
  PERFORMANCE: 'Desempenho',
  QUALITY: 'Qualidade de código',
  TESTING: 'Testes',
  OPERATIONS: 'Operações',
  DOCUMENTATION: 'Documentação',
};
export const RECOMMENDATION_DECISION_LABELS: Readonly<Record<RecommendationDecision, string>> = {
  PENDING: 'Pendente',
  APPROVED: 'Aprovada',
  REJECTED: 'Rejeitada',
  DEFERRED: 'Adiada',
};
export const SEVERITY_ORDER: readonly AgentFindingSeverity[] = [
  'CRITICAL',
  'HIGH',
  'MEDIUM',
  'LOW',
];

export const AGENT_OPS_LIMITS = {
  promptMin: 20,
  promptMax: 2000,
  /** Hard ceiling, whatever the environment says. */
  maxTasks: 6,
  objectiveMin: 20,
  objectiveMax: 600,
  findingsPerTask: 8,
  findingTitle: 120,
  findingArea: 80,
  findingText: 2000,
  findingFiles: 10,
  decisionNote: 500,
  planItems: 12,
} as const;

// ─────────────────────────── request screening ───────────────────────────

export type AgentRequestTextProblem =
  'too-short' | 'too-long' | 'personal-document' | 'email' | 'long-number';

/**
 * Deterministic guard on the admin's request text before anything is sent to a
 * model: requests are about the PROJECT, never about customers. Rejects valid
 * CPF/CNPJ numbers, e-mail addresses and long digit sequences (account, card or
 * phone numbers). Returns the normalized text or the problems found.
 */
export function screenAgentRequestText(
  raw: string,
): { ok: true; text: string } | { ok: false; problems: AgentRequestTextProblem[] } {
  // Control characters out (keep newlines and tabs), whitespace trimmed.
  // eslint-disable-next-line no-control-regex
  const text = raw.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
  const problems: AgentRequestTextProblem[] = [];
  if (text.length < AGENT_OPS_LIMITS.promptMin) problems.push('too-short');
  if (text.length > AGENT_OPS_LIMITS.promptMax) problems.push('too-long');

  const candidates = text.match(/\d[\d.\-/ ]{9,}\d/g) ?? [];
  for (const c of candidates) {
    const digits = c.replace(/\D/g, '');
    if (
      (digits.length === 11 && isValidCpf(digits)) ||
      (digits.length === 14 && isValidCnpj(digits))
    ) {
      if (!problems.includes('personal-document')) problems.push('personal-document');
    } else if (digits.length >= 10 && !problems.includes('long-number')) {
      problems.push('long-number');
    }
  }
  if (/[^\s@]+@[^\s@]+\.[a-z]{2,}/i.test(text)) problems.push('email');
  return problems.length ? { ok: false, problems } : { ok: true, text };
}

export const AGENT_REQUEST_TEXT_MESSAGES: Readonly<Record<AgentRequestTextProblem, string>> = {
  'too-short': `Descreva a solicitação com ao menos ${AGENT_OPS_LIMITS.promptMin} caracteres.`,
  'too-long': `A solicitação aceita no máximo ${AGENT_OPS_LIMITS.promptMax} caracteres.`,
  'personal-document':
    'A solicitação contém um CPF ou CNPJ. Agentes analisam o projeto, nunca dados de clientes.',
  email: 'A solicitação contém um e-mail. Remova dados pessoais.',
  'long-number':
    'A solicitação contém uma sequência longa de dígitos (conta, cartão, telefone?). Remova-a.',
};

// ─────────────────────────────── API views ───────────────────────────────

export interface AgentDefinitionView {
  key: string;
  name: string;
  description: string;
  capabilities: string[];
  tools: string[];
  version: string;
}

export interface AgentToolView {
  name: string;
  access: 'read' | 'record';
  /** code: repository files; aggregate: counts/rates/costs/titles. Never personal data. */
  dataClass: 'code' | 'aggregate';
  description: string;
}

export interface AgentOpsConfigView {
  available: boolean;
  reason: string | null;
  model: string;
  maxCostUsd: number;
  dailyBudgetUsd: number;
  spentTodayUsd: number;
  maxTasks: number;
  maxTurnsPerTask: number;
  timeoutMs: number;
}

export interface AgentRequestSummary {
  id: string;
  prompt: string;
  status: AgentRequestStatus;
  requestedBy: { id: string; name: string };
  model: string;
  maxCostUsd: string;
  costUsd: string;
  inputTokens: number;
  outputTokens: number;
  taskCount: number;
  findingCount: number;
  errorCode: string | null;
  cancelRequested: boolean;
  purpose: AgentRequestPurpose;
  /** "Investigar mais" (Phase 4) or proposal (Phase 5): the finding this request is about. */
  parentFinding: { id: string; requestId: string; ref: string; title: string } | null;
  queuedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface AgentToolCallView {
  seq: number;
  tool: string;
  input: unknown;
  ok: boolean;
  outputChars: number;
  durationMs: number;
}

export interface AgentTaskView {
  id: string;
  seq: number;
  agentKey: string;
  agentName: string;
  agentVersion: string;
  objective: string;
  status: AgentTaskStatus;
  stopReason: string | null;
  errorCode: string | null;
  summary: string | null;
  turns: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: string;
  startedAt: string | null;
  finishedAt: string | null;
  toolCalls: AgentToolCallView[];
}

export interface AgentFindingView {
  id: string;
  requestId: string;
  taskId: string;
  ref: string;
  agentKey: string;
  title: string;
  category: AgentFindingCategory;
  severity: AgentFindingSeverity;
  area: string;
  description: string;
  evidence: string;
  recommendation: string;
  files: string[];
  decision: RecommendationDecision;
  decisionNote: string | null;
  decidedBy: { id: string; name: string } | null;
  decidedAt: string | null;
  createdAt: string;
  /** Later requests in which an agent found this again (refused as duplicate). */
  recurrenceCount: number;
  /** Latest implementation proposal for this finding (Phase 5). */
  proposal: { id: string; requestId: string; status: ImplementationProposalStatus } | null;
}

export type PlanHorizon = 'NOW' | 'NEXT' | 'LATER';
export type PlanEffort = 'S' | 'M' | 'L';

export interface AgentPlanItem {
  title: string;
  rationale: string;
  refs: string[];
  horizon: PlanHorizon;
  effort: PlanEffort;
}

export interface AgentReport {
  /** MODEL: written by the model and validated; DETERMINISTIC: ordered by code (fallback). */
  source: 'MODEL' | 'DETERMINISTIC';
  summary: string;
  items: AgentPlanItem[];
  /** Why the model report was discarded, when source is DETERMINISTIC. */
  fallbackReason?: string;
}

export interface AgentRequestDetail extends AgentRequestSummary {
  planSource: 'MODEL' | 'DETERMINISTIC' | null;
  planSummary: string | null;
  report: AgentReport | null;
  tasks: AgentTaskView[];
  findings: AgentFindingView[];
  /** Comparison with earlier executions (Phase 4); null while running. */
  comparison: AgentRunComparison | null;
  /** Phase 5: the proposal written by this request (purpose PROPOSAL). */
  proposal: AgentProposalView | null;
  /** Phase 6: the implementation run of this request (purpose IMPLEMENTATION). */
  implementation: AgentImplementationRunView | null;
}

/** Earlier finding referenced by a comparison. */
export interface EarlierFindingRef {
  id: string;
  requestId: string;
  ref: string;
  title: string;
  severity: AgentFindingSeverity;
  decision: RecommendationDecision;
}

export interface AgentRunComparison {
  /** Latest earlier regular request that finished with findings, if any. */
  previousRequestId: string | null;
  /** Findings recorded for the first time in this request. */
  newCount: number;
  /** Earlier findings an agent found again here (still present). */
  recurring: EarlierFindingRef[];
  /**
   * Findings of the previous request by agents that also ran here, neither
   * recorded nor found again. Not proof of a fix: the agent may just not
   * have looked there.
   */
  notSeenAgain: EarlierFindingRef[];
}

export const AGENT_FOLLOW_UP_QUESTION_MAX = 500;

export interface AgentOpsOverview {
  requests30d: number;
  byStatus30d: Partial<Record<AgentRequestStatus, number>>;
  active: number;
  costTodayUsd: string;
  cost30dUsd: string;
  avgDurationMs30d: number | null;
  findingsByDecision: Record<RecommendationDecision, number>;
  findingsBySeverityPending: Record<AgentFindingSeverity, number>;
}

export const PLAN_HORIZON_LABELS: Readonly<Record<PlanHorizon, string>> = {
  NOW: 'Agora',
  NEXT: 'Em seguida',
  LATER: 'Depois',
};
export const PLAN_EFFORT_LABELS: Readonly<Record<PlanEffort, string>> = {
  S: 'Pequeno',
  M: 'Médio',
  L: 'Grande',
};

export const AGENT_OPS_SHARED_ENUMS = {
  AgentRequestStatus,
  AgentTaskStatus,
  AgentFindingSeverity,
  AgentFindingCategory,
  RecommendationDecision,
  AgentRequestPurpose,
  ImplementationProposalStatus,
  ImplementationRunStatus,
} as const;
