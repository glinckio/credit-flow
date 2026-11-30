import type {
  AgentFindingSeverity,
  AgentRequestStatus,
  AgentTaskStatus,
  RecommendationDecision,
} from '@creditflow/shared';
import type { BadgeProps } from '@/components/ui/badge';

/** Agentic Operations (ADR-0013): query keys, labels and formatting shared by its screens. */

export const EXAMPLE_REQUEST =
  'Analise o projeto, identifique oportunidades de melhoria na arquitetura, segurança e performance, investigue os problemas encontrados e apresente um plano priorizado.';

export const agentOpsKeys = {
  all: ['agent-ops'] as const,
  config: ['agent-ops', 'config'] as const,
  overview: ['agent-ops', 'overview'] as const,
  agents: ['agent-ops', 'agents'] as const,
  tools: ['agent-ops', 'tools'] as const,
  implementationAvailability: ['agent-ops', 'implementation-availability'] as const,
  requests: ['agent-ops', 'requests'] as const,
  request: (id: string) => ['agent-ops', 'requests', id] as const,
  findings: (decision: string, severity: string) =>
    ['agent-ops', 'findings', decision, severity] as const,
};

export const REQUEST_STATUS: Record<AgentRequestStatus, [string, BadgeProps['variant']]> = {
  QUEUED: ['Na fila', 'secondary'],
  PLANNING: ['Planejando', 'secondary'],
  RUNNING: ['Agentes trabalhando', 'secondary'],
  CONSOLIDATING: ['Consolidando', 'secondary'],
  SUCCEEDED: ['Concluída', 'success'],
  PARTIAL: ['Concluída com ressalvas', 'warning'],
  FAILED: ['Falhou', 'destructive'],
  CANCELLED: ['Cancelada', 'outline'],
};

export const TASK_STATUS: Record<AgentTaskStatus, [string, BadgeProps['variant']]> = {
  PENDING: ['Aguardando', 'secondary'],
  RUNNING: ['Em execução', 'secondary'],
  SUCCEEDED: ['Concluída', 'success'],
  FAILED: ['Falhou', 'destructive'],
  SKIPPED: ['Não executada', 'outline'],
  CANCELLED: ['Cancelada', 'outline'],
};

export const ERROR_LABELS: Record<string, string> = {
  'no-findings': 'nenhum achado registrado',
  'provider-error': 'falha ao chamar o modelo',
  refused: 'o modelo recusou a solicitação',
  interrupted: 'interrompida (o worker parou)',
  timeout: 'prazo esgotado',
  budget: 'orçamento esgotado',
  max_turns: 'limite de turnos',
  max_tokens: 'resposta longa demais',
  'internal-error': 'erro interno',
};

export const STOP_LABELS: Record<string, string> = {
  done: 'terminou',
  max_turns: 'limite de turnos',
  budget: 'limite de custo',
  timeout: 'prazo esgotado',
  cancelled: 'cancelada',
  refusal: 'recusa do modelo',
  max_tokens: 'resposta longa demais',
  error: 'erro do provedor',
};

export const SEVERITY_VARIANT: Record<AgentFindingSeverity, BadgeProps['variant']> = {
  CRITICAL: 'destructive',
  HIGH: 'destructive',
  MEDIUM: 'warning',
  LOW: 'secondary',
};

export const DECISION_VARIANT: Record<RecommendationDecision, BadgeProps['variant']> = {
  PENDING: 'secondary',
  APPROVED: 'success',
  REJECTED: 'outline',
  DEFERRED: 'warning',
};

export const usd = (v: string | number | null | undefined, digits = 4) =>
  v === null || v === undefined ? '—' : `US$ ${Number(v).toFixed(digits)}`;

export function duration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return '—';
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}min ${s % 60}s`;
}

export const elapsed = (from: string | null, to: string | null) =>
  from && to ? duration(new Date(to).getTime() - new Date(from).getTime()) : '—';
