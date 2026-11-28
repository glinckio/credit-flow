import {
  AGENT_CATEGORY_LABELS,
  AGENT_SEVERITY_LABELS,
  type AgentFindingView,
  type AgentRequestStatus,
  RECOMMENDATION_DECISION_LABELS,
  type RecommendationDecision,
} from '@creditflow/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Check, Clock, RotateCcw, X } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { api, errorMessage } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { DECISION_VARIANT, REQUEST_STATUS, SEVERITY_VARIANT, agentOpsKeys } from './labels';

export function RequestStatusBadge({ status }: { status: AgentRequestStatus }) {
  const [label, variant] = REQUEST_STATUS[status];
  return <Badge variant={variant}>{label}</Badge>;
}

/** Shown wherever a recommendation can be approved: approving is not implementing. */
export function ApprovalDisclaimer() {
  return (
    <p className="text-xs text-muted-foreground">
      Aprovar uma recomendação registra concordância. <strong>Não autoriza</strong> implementação,
      merge ou deploy: cada um desses passos exigirá uma autorização própria.
    </p>
  );
}

export function FindingCard({
  finding: f,
  canReview,
  showRequestLink = false,
  anchor = false,
}: {
  finding: AgentFindingView;
  canReview: boolean;
  showRequestLink?: boolean;
  /** Adds id="finding-F1" so the prioritized plan can link to it (one request per page). */
  anchor?: boolean;
}) {
  const qc = useQueryClient();
  const [note, setNote] = useState('');
  const decide = useMutation({
    mutationFn: (decision: RecommendationDecision) =>
      api.patch<AgentFindingView>(`/agent-ops/findings/${f.id}`, {
        decision,
        note: note.trim() || undefined,
      }),
    onSuccess: () => {
      setNote('');
      void qc.invalidateQueries({ queryKey: agentOpsKeys.all });
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  return (
    <li
      id={anchor ? `finding-${f.ref}` : undefined}
      className="rounded-lg border bg-card p-4 shadow-xs"
      data-testid={`finding-${f.ref}`}
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono text-xs text-muted-foreground">{f.ref}</span>
        <Badge variant={SEVERITY_VARIANT[f.severity]}>
          Severidade {AGENT_SEVERITY_LABELS[f.severity].toLowerCase()}
        </Badge>
        <Badge variant="outline">{AGENT_CATEGORY_LABELS[f.category]}</Badge>
        <span className="text-xs text-muted-foreground">
          {f.area} · agente {f.agentKey}
        </span>
        <Badge variant={DECISION_VARIANT[f.decision]} className="ml-auto">
          {RECOMMENDATION_DECISION_LABELS[f.decision]}
        </Badge>
      </div>
      <h3 className="mt-2 font-semibold">{f.title}</h3>
      <dl className="mt-2 space-y-2 text-sm">
        <div>
          <dt className="font-medium">Situação atual</dt>
          <dd className="text-muted-foreground">{f.description}</dd>
        </div>
        <div>
          <dt className="font-medium">Evidência</dt>
          <dd className="text-muted-foreground">{f.evidence}</dd>
        </div>
        <div>
          <dt className="font-medium">Recomendação</dt>
          <dd>{f.recommendation}</dd>
        </div>
        <div>
          <dt className="font-medium">Arquivos</dt>
          <dd className="flex flex-wrap gap-1">
            {f.files.map((file) => (
              <code key={file} className="rounded bg-muted px-1.5 py-0.5 text-xs">
                {file}
              </code>
            ))}
          </dd>
        </div>
      </dl>
      {f.decision !== 'PENDING' && (
        <p className="mt-2 text-xs text-muted-foreground">
          {RECOMMENDATION_DECISION_LABELS[f.decision]} por {f.decidedBy?.name ?? '—'} em{' '}
          {formatDateTime(f.decidedAt)}
          {f.decisionNote ? ` — “${f.decisionNote}”` : ''}
        </p>
      )}
      {showRequestLink && (
        <Link
          to={`/admin/agentic/solicitacoes/${f.requestId}`}
          className="mt-2 inline-block text-xs text-primary underline-offset-4 hover:underline"
        >
          Ver solicitação de origem
        </Link>
      )}
      {canReview && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {f.decision === 'PENDING' ? (
            <>
              <Input
                aria-label={`Nota da decisão sobre ${f.ref}`}
                placeholder="Nota (opcional)"
                maxLength={500}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                className="h-8 max-w-xs"
              />
              <Button
                size="sm"
                onClick={() => decide.mutate('APPROVED')}
                disabled={decide.isPending}
              >
                <Check aria-hidden /> Aprovar
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => decide.mutate('REJECTED')}
                disabled={decide.isPending}
              >
                <X aria-hidden /> Rejeitar
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => decide.mutate('DEFERRED')}
                disabled={decide.isPending}
              >
                <Clock aria-hidden /> Adiar
              </Button>
            </>
          ) : (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => decide.mutate('PENDING')}
              disabled={decide.isPending}
            >
              <RotateCcw aria-hidden /> Reabrir
            </Button>
          )}
        </div>
      )}
    </li>
  );
}
