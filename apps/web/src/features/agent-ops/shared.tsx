import {
  AGENT_CATEGORY_LABELS,
  AGENT_SEVERITY_LABELS,
  AGENT_FOLLOW_UP_QUESTION_MAX,
  PROPOSAL_STATUS_LABELS,
  type AgentFindingView,
  type AgentRequestDetail,
  type AgentRequestStatus,
  RECOMMENDATION_DECISION_LABELS,
  type RecommendationDecision,
} from '@creditflow/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Check, Clock, FileCode2, RotateCcw, Search, X } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Alert } from '@/components/ui/alert';
import { Dialog } from '@/components/ui/dialog';
import { Input, Textarea } from '@/components/ui/input';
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
  canRequest = false,
}: {
  finding: AgentFindingView;
  canReview: boolean;
  /** Shows "Investigar mais" (new paid request deepening this finding). */
  canRequest?: boolean;
  showRequestLink?: boolean;
  /** Adds id="finding-F1" so the prioritized plan can link to it (one request per page). */
  anchor?: boolean;
}) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [note, setNote] = useState('');
  const [investigating, setInvestigating] = useState(false);
  const [question, setQuestion] = useState('');
  const investigate = useMutation({
    mutationFn: () =>
      api.post<AgentRequestDetail>(`/agent-ops/findings/${f.id}/investigate`, {
        question: question.trim() || undefined,
      }),
    onSuccess: (req) => {
      setInvestigating(false);
      setQuestion('');
      toast.success(`Aprofundamento de ${f.ref} enviado ao orquestrador.`);
      void qc.invalidateQueries({ queryKey: agentOpsKeys.all });
      void navigate(`/admin/agentic/solicitacoes/${req.id}`);
    },
  });
  const [proposing, setProposing] = useState(false);
  const propose = useMutation({
    mutationFn: () => api.post<AgentRequestDetail>(`/agent-ops/findings/${f.id}/propose`),
    onSuccess: (req) => {
      setProposing(false);
      toast.success(`Proposta de implementação de ${f.ref} solicitada.`);
      void qc.invalidateQueries({ queryKey: agentOpsKeys.all });
      void navigate(`/admin/agentic/solicitacoes/${req.id}`);
    },
  });
  const canPropose =
    canRequest && f.decision === 'APPROVED' && (!f.proposal || f.proposal.status === 'DECLINED');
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
        {f.recurrenceCount > 0 && (
          <Badge variant="warning" title="Encontrado de novo em análises posteriores">
            Reapareceu em {f.recurrenceCount} {f.recurrenceCount === 1 ? 'análise' : 'análises'}
          </Badge>
        )}
        {f.proposal && (
          <Link to={`/admin/agentic/solicitacoes/${f.proposal.requestId}`}>
            <Badge variant={f.proposal.status === 'AUTHORIZED' ? 'success' : 'secondary'}>
              Proposta: {PROPOSAL_STATUS_LABELS[f.proposal.status].toLowerCase()}
            </Badge>
          </Link>
        )}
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
      {canRequest && (
        <Button size="sm" variant="ghost" className="mt-2" onClick={() => setInvestigating(true)}>
          <Search aria-hidden /> Investigar mais
        </Button>
      )}
      {canPropose && (
        <Button size="sm" variant="ghost" className="mt-2" onClick={() => setProposing(true)}>
          <FileCode2 aria-hidden /> Gerar proposta de implementação
        </Button>
      )}
      <Dialog
        open={proposing}
        onOpenChange={(o) => {
          if (!o) {
            setProposing(false);
            propose.reset();
          }
        }}
        title={`Gerar proposta de implementação para ${f.ref}?`}
        description="O planejador de implementação vai ler o código e escrever a proposta: arquivos, passos, testes, riscos e rollback. É só texto — nada é alterado no código. Tem custo, com os mesmos limites de qualquer solicitação. Depois, autorizar a implementação é um passo separado."
        footer={
          <>
            <Button variant="outline" onClick={() => setProposing(false)}>
              Voltar
            </Button>
            <Button onClick={() => propose.mutate()} loading={propose.isPending}>
              Confirmar
            </Button>
          </>
        }
      >
        {propose.isError && <Alert variant="destructive" title={errorMessage(propose.error)} />}
      </Dialog>
      <Dialog
        open={investigating}
        onOpenChange={(o) => {
          if (!o) {
            setInvestigating(false);
            investigate.reset();
          }
        }}
        title={`Investigar mais ${f.ref}?`}
        description="O especialista que registrou o achado vai aprofundá-lo: confirmar ou refutar, delimitar o impacto e detalhar a correção. É uma nova solicitação, com os mesmos limites de custo; nada é alterado no código."
        footer={
          <>
            <Button variant="outline" onClick={() => setInvestigating(false)}>
              Voltar
            </Button>
            <Button onClick={() => investigate.mutate()} loading={investigate.isPending}>
              Confirmar
            </Button>
          </>
        }
      >
        <Textarea
          aria-label="Pergunta para o aprofundamento"
          placeholder="Pergunta opcional (ex.: qual o pior caso? há teste cobrindo?)"
          maxLength={AGENT_FOLLOW_UP_QUESTION_MAX}
          rows={3}
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
        />
        {investigate.isError && (
          <Alert variant="destructive" className="mt-3" title={errorMessage(investigate.error)} />
        )}
      </Dialog>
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
