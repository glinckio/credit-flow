/**
 * Builder (ADR-0012): an agent reads the project's source code (read-only)
 * and records improvement insights, shown to admins in the web app. Values
 * mirror the Prisma enums (guarded by an integration test).
 */

type ValueOf<T> = T[keyof T];

export const BuilderRunStatus = {
  QUEUED: 'QUEUED',
  RUNNING: 'RUNNING',
  SUCCEEDED: 'SUCCEEDED',
  FAILED: 'FAILED',
} as const;
export type BuilderRunStatus = ValueOf<typeof BuilderRunStatus>;

export const BuilderTrigger = {
  /** "Gerar insights" clicked in the web app. */
  WEB: 'WEB',
  /** /builder command (CLI). */
  CLI: 'CLI',
} as const;
export type BuilderTrigger = ValueOf<typeof BuilderTrigger>;

export const InsightCategory = {
  FEATURE: 'FEATURE',
  UX: 'UX',
  QUALITY: 'QUALITY',
  PERFORMANCE: 'PERFORMANCE',
  SECURITY: 'SECURITY',
  OBSERVABILITY: 'OBSERVABILITY',
  ACCESSIBILITY: 'ACCESSIBILITY',
  DOCUMENTATION: 'DOCUMENTATION',
} as const;
export type InsightCategory = ValueOf<typeof InsightCategory>;

export const InsightPriority = { HIGH: 'HIGH', MEDIUM: 'MEDIUM', LOW: 'LOW' } as const;
export type InsightPriority = ValueOf<typeof InsightPriority>;

export const InsightStatus = {
  NEW: 'NEW',
  ACCEPTED: 'ACCEPTED',
  DISMISSED: 'DISMISSED',
} as const;
export type InsightStatus = ValueOf<typeof InsightStatus>;

export const INSIGHT_CATEGORY_LABELS: Readonly<Record<InsightCategory, string>> = {
  FEATURE: 'Nova funcionalidade',
  UX: 'Experiência de uso',
  QUALITY: 'Qualidade de código',
  PERFORMANCE: 'Desempenho',
  SECURITY: 'Segurança',
  OBSERVABILITY: 'Observabilidade',
  ACCESSIBILITY: 'Acessibilidade',
  DOCUMENTATION: 'Documentação',
};

export const INSIGHT_PRIORITY_LABELS: Readonly<Record<InsightPriority, string>> = {
  HIGH: 'Alta',
  MEDIUM: 'Média',
  LOW: 'Baixa',
};

export const INSIGHT_LIMITS = {
  maxInsightsPerRun: 15,
  title: 120,
  area: 80,
  text: 2000,
  maxFiles: 10,
} as const;

export interface BuilderRun {
  id: string;
  trigger: BuilderTrigger;
  status: BuilderRunStatus;
  requestedBy: { id: string; name: string } | null;
  model: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: string | null;
  errorCode: string | null;
  summary: string | null;
  insightCount: number;
  queuedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface BuilderInsight {
  id: string;
  runId: string;
  title: string;
  category: InsightCategory;
  priority: InsightPriority;
  area: string;
  description: string;
  rationale: string;
  suggestion: string;
  files: string[];
  status: InsightStatus;
  reviewedBy: { id: string; name: string } | null;
  reviewedAt: string | null;
  createdAt: string;
}

export const BUILDER_SHARED_ENUMS = {
  BuilderRunStatus,
  BuilderTrigger,
  InsightCategory,
  InsightPriority,
  InsightStatus,
} as const;
