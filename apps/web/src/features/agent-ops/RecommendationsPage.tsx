import {
  AGENT_SEVERITY_LABELS,
  type AgentFindingView,
  Permission,
  RECOMMENDATION_DECISION_LABELS,
  type RecommendationDecision,
  SEVERITY_ORDER,
} from '@creditflow/shared';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { ErrorState } from '@/app/pages/ErrorState';
import { PageHeader } from '@/components/page-header';
import { buttonVariants } from '@/components/ui/button';
import { Select } from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';
import { useCurrentUser } from '@/features/auth/auth-api';
import { api } from '@/lib/api';
import { agentOpsKeys } from './labels';
import { ApprovalDisclaimer, FindingCard } from './shared';

const DECISIONS = Object.keys(RECOMMENDATION_DECISION_LABELS) as RecommendationDecision[];

/** Recommendations of every request, most severe first, with the human decision. */
export function RecommendationsPage() {
  const { data: me } = useCurrentUser();
  const canReview = me?.permissions.includes(Permission.AGENT_OPS_REVIEW) ?? false;
  const canRequest = me?.permissions.includes(Permission.AGENT_OPS_REQUEST) ?? false;
  const [decision, setDecision] = useState<RecommendationDecision | 'ALL'>('PENDING');
  const [severity, setSeverity] = useState<string>('ALL');

  const findings = useQuery({
    queryKey: agentOpsKeys.findings(decision, severity),
    queryFn: ({ signal }) =>
      api.get<AgentFindingView[]>('/agent-ops/findings', {
        query: {
          decision: decision === 'ALL' ? undefined : decision,
          severity: severity === 'ALL' ? undefined : severity,
        },
        signal,
      }),
  });

  return (
    <>
      <PageHeader
        title="Recomendações dos agentes"
        description="Achados de todas as solicitações de Agentic Operations, mais severos primeiro."
        actions={
          <Link to="/admin/agentic" className={buttonVariants({ variant: 'outline' })}>
            <ArrowLeft aria-hidden /> Agentic Operations
          </Link>
        }
      />
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <label className="text-xs text-muted-foreground">
          Decisão
          <Select
            aria-label="Filtrar por decisão"
            className="mt-1"
            value={decision}
            onChange={(e) => setDecision(e.target.value as RecommendationDecision | 'ALL')}
          >
            {DECISIONS.map((d) => (
              <option key={d} value={d}>
                {RECOMMENDATION_DECISION_LABELS[d]}
              </option>
            ))}
            <option value="ALL">Todas</option>
          </Select>
        </label>
        <label className="text-xs text-muted-foreground">
          Severidade
          <Select
            aria-label="Filtrar por severidade"
            className="mt-1"
            value={severity}
            onChange={(e) => setSeverity(e.target.value)}
          >
            <option value="ALL">Todas</option>
            {SEVERITY_ORDER.map((s) => (
              <option key={s} value={s}>
                {AGENT_SEVERITY_LABELS[s]}
              </option>
            ))}
          </Select>
        </label>
      </div>
      {canReview && <ApprovalDisclaimer />}
      <div className="mt-3">
        {findings.isPending ? (
          <Spinner />
        ) : findings.isError ? (
          <ErrorState error={findings.error} onRetry={() => void findings.refetch()} />
        ) : findings.data.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nenhuma recomendação neste filtro.</p>
        ) : (
          <ul className="space-y-3">
            {findings.data.map((f) => (
              <FindingCard
                key={f.id}
                finding={f}
                canReview={canReview}
                canRequest={canRequest}
                showRequestLink
              />
            ))}
          </ul>
        )}
      </div>
    </>
  );
}
