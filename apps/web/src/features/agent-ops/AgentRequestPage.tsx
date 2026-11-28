import {
  type AgentRequestDetail,
  type AgentRunComparison,
  type EarlierFindingRef,
  RECOMMENDATION_DECISION_LABELS,
  type AgentTaskView,
  PLAN_EFFORT_LABELS,
  PLAN_HORIZON_LABELS,
  Permission,
  isActiveAgentRequest,
} from '@creditflow/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Ban } from 'lucide-react';
import { Link, useParams } from 'react-router';
import { toast } from 'sonner';
import { ErrorState } from '@/app/pages/ErrorState';
import { PageHeader } from '@/components/page-header';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button, buttonVariants } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Spinner } from '@/components/ui/spinner';
import { useCurrentUser } from '@/features/auth/auth-api';
import { api, errorMessage } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { ERROR_LABELS, STOP_LABELS, TASK_STATUS, agentOpsKeys, elapsed, usd } from './labels';
import { ApprovalDisclaimer, FindingCard, RequestStatusBadge } from './shared';

/** One request: the orchestrator's plan, each delegated task with its tool trace, findings and report. */
export function AgentRequestPage() {
  const { id = '' } = useParams();
  const qc = useQueryClient();
  const { data: me } = useCurrentUser();
  const canRequest = me?.permissions.includes(Permission.AGENT_OPS_REQUEST) ?? false;
  const canReview = me?.permissions.includes(Permission.AGENT_OPS_REVIEW) ?? false;

  const req = useQuery({
    queryKey: agentOpsKeys.request(id),
    queryFn: ({ signal }) => api.get<AgentRequestDetail>(`/agent-ops/requests/${id}`, { signal }),
    refetchInterval: (q) =>
      q.state.data && isActiveAgentRequest(q.state.data.status) ? 2500 : false,
  });
  const cancel = useMutation({
    mutationFn: () => api.post<AgentRequestDetail>(`/agent-ops/requests/${id}/cancel`),
    onSuccess: () => {
      toast.success(
        'Cancelamento solicitado: os agentes param antes da próxima chamada ao modelo.',
      );
      void qc.invalidateQueries({ queryKey: agentOpsKeys.all });
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  if (req.isPending) return <Spinner />;
  if (req.isError) return <ErrorState error={req.error} onRetry={() => void req.refetch()} />;
  const r = req.data;
  const active = isActiveAgentRequest(r.status);
  const byRef = new Map(r.findings.map((f) => [f.ref, f]));

  return (
    <>
      <PageHeader
        title="Solicitação de análise"
        description={
          <>
            {formatDateTime(r.queuedAt)} · por {r.requestedBy.name} · {r.model}
          </>
        }
        actions={
          <>
            <Link to="/admin/agentic" className={buttonVariants({ variant: 'outline' })}>
              <ArrowLeft aria-hidden /> Voltar
            </Link>
            {canRequest && active && (
              <Button
                variant="destructive"
                onClick={() => cancel.mutate()}
                loading={cancel.isPending}
                disabled={r.cancelRequested}
              >
                <Ban aria-hidden /> {r.cancelRequested ? 'Cancelando…' : 'Cancelar'}
              </Button>
            )}
          </>
        }
      />

      <div className="space-y-6">
        <Card>
          <CardContent className="space-y-3 pt-5">
            <div className="flex flex-wrap items-center gap-2">
              <RequestStatusBadge status={r.status} />
              {r.errorCode && (
                <span className="text-sm text-muted-foreground">
                  {ERROR_LABELS[r.errorCode] ?? r.errorCode}
                </span>
              )}
              <span className="ml-auto text-sm text-muted-foreground tabular-nums">
                Custo {usd(r.costUsd)} de {usd(r.maxCostUsd, 2)} · {r.inputTokens + r.outputTokens}{' '}
                tokens · {elapsed(r.startedAt, r.finishedAt)}
              </span>
            </div>
            <blockquote className="border-l-2 pl-3 text-sm whitespace-pre-wrap">
              {r.prompt}
            </blockquote>
            {active && (
              <Spinner label="Executando em segundo plano; esta página se atualiza sozinha." />
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Plano do orquestrador</CardTitle>
            <CardDescription>
              {r.planSource === 'DETERMINISTIC'
                ? 'Plano determinístico (o plano do modelo não estava disponível ou era inválido).'
                : r.planSource === 'MODEL'
                  ? 'Proposto pelo modelo e validado por código (só agentes do registro).'
                  : 'Aguardando o planejamento.'}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {r.planSummary && <p className="text-sm">{r.planSummary}</p>}
            {r.tasks.length === 0 ? (
              <p className="text-sm text-muted-foreground">Nenhuma tarefa ainda.</p>
            ) : (
              <ol className="space-y-3">
                {r.tasks.map((t) => (
                  <TaskItem key={t.id} task={t} />
                ))}
              </ol>
            )}
          </CardContent>
        </Card>

        {r.parentFinding && (
          <Alert variant="info" title={`Aprofundamento do achado ${r.parentFinding.ref}`}>
            {r.parentFinding.title} ·{' '}
            <Link
              to={`/admin/agentic/solicitacoes/${r.parentFinding.requestId}`}
              className="text-primary underline-offset-4 hover:underline"
            >
              ver solicitação de origem
            </Link>
          </Alert>
        )}

        {r.comparison && <ComparisonCard comparison={r.comparison} />}

        {r.report && (
          <Card>
            <CardHeader>
              <CardTitle>Plano priorizado</CardTitle>
              <CardDescription>
                {r.report.source === 'MODEL'
                  ? 'Consolidado pelo modelo e validado por código (cita só achados existentes; todos os críticos e altos incluídos).'
                  : `Ordenado por severidade, sem redação do modelo${r.report.fallbackReason ? ` (${r.report.fallbackReason})` : ''}.`}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <p className="text-sm">{r.report.summary}</p>
              <ol className="space-y-2" aria-label="Itens do plano priorizado">
                {r.report.items.map((item, i) => (
                  <li key={i} className="rounded-md border p-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold">
                        {i + 1}. {item.title}
                      </span>
                      <Badge variant={item.horizon === 'NOW' ? 'destructive' : 'secondary'}>
                        {PLAN_HORIZON_LABELS[item.horizon]}
                      </Badge>
                      <Badge variant="outline">
                        Esforço {PLAN_EFFORT_LABELS[item.effort].toLowerCase()}
                      </Badge>
                    </div>
                    <p className="mt-1 text-sm text-muted-foreground">{item.rationale}</p>
                    <p className="mt-1 text-xs">
                      Achados:{' '}
                      {item.refs.map((ref) => (
                        <a
                          key={ref}
                          href={`#finding-${ref}`}
                          className="mr-2 font-mono text-primary"
                        >
                          {ref}
                          {byRef.get(ref) ? ` (${byRef.get(ref)!.title})` : ''}
                        </a>
                      ))}
                    </p>
                  </li>
                ))}
              </ol>
            </CardContent>
          </Card>
        )}

        <section aria-labelledby="findings-title" className="space-y-3">
          <h2 id="findings-title" className="text-base font-semibold">
            Achados e recomendações ({r.findings.length})
          </h2>
          {canReview && r.findings.length > 0 && <ApprovalDisclaimer />}
          {r.findings.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nenhum achado registrado.</p>
          ) : (
            <ul className="space-y-3">
              {r.findings.map((f) => (
                <FindingCard
                  key={f.id}
                  finding={f}
                  canReview={canReview}
                  canRequest={canRequest}
                  anchor
                />
              ))}
            </ul>
          )}
        </section>
        {r.status === 'FAILED' && r.findings.length === 0 && (
          <Alert variant="warning" title="A solicitação terminou sem recomendações">
            Veja as tarefas acima para o motivo de cada especialista.
          </Alert>
        )}
      </div>
    </>
  );
}

function TaskItem({ task: t }: { task: AgentTaskView }) {
  const [label, variant] = TASK_STATUS[t.status];
  return (
    <li className="rounded-md border p-3" data-testid={`task-${t.agentKey}`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">
          {t.seq}. {t.agentName}
        </span>
        <Badge variant={variant}>{label}</Badge>
        {t.stopReason && t.stopReason !== 'done' && (
          <span className="text-xs text-muted-foreground">
            ({STOP_LABELS[t.stopReason] ?? t.stopReason})
          </span>
        )}
        {t.errorCode && (
          <span className="text-xs text-muted-foreground">
            {ERROR_LABELS[t.errorCode] ?? t.errorCode}
          </span>
        )}
        <span className="ml-auto text-xs text-muted-foreground tabular-nums">
          {t.turns} turnos · {usd(t.costUsd)} · {elapsed(t.startedAt, t.finishedAt)} ·{' '}
          {t.agentVersion}
        </span>
      </div>
      <p className="mt-1 text-sm">{t.objective}</p>
      {t.summary && <p className="mt-1 text-sm text-muted-foreground">{t.summary}</p>}
      {t.toolCalls.length > 0 && (
        <details className="mt-2">
          <summary className="cursor-pointer text-xs text-muted-foreground">
            Rastro de ferramentas ({t.toolCalls.length})
          </summary>
          <ol className="mt-1 space-y-0.5 font-mono text-xs">
            {t.toolCalls.map((c) => (
              <li key={c.seq} className={c.ok ? '' : 'text-destructive'}>
                {c.seq}. {c.tool} {JSON.stringify(c.input)} → {c.ok ? 'ok' : 'erro'} ·{' '}
                {c.outputChars} chars · {c.durationMs} ms
              </li>
            ))}
          </ol>
        </details>
      )}
    </li>
  );
}

function EarlierList({ items }: { items: EarlierFindingRef[] }) {
  return (
    <ul className="mt-1 space-y-1 text-sm">
      {items.map((f) => (
        <li key={f.id}>
          <Link
            to={`/admin/agentic/solicitacoes/${f.requestId}`}
            className="font-mono text-xs text-primary underline-offset-4 hover:underline"
          >
            {f.ref}
          </Link>{' '}
          {f.title}{' '}
          <span className="text-xs text-muted-foreground">
            ({RECOMMENDATION_DECISION_LABELS[f.decision].toLowerCase()})
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Comparison with earlier executions (Phase 4). */
function ComparisonCard({ comparison: c }: { comparison: AgentRunComparison }) {
  return (
    <Card data-testid="comparison">
      <CardHeader>
        <CardTitle>Comparação com análises anteriores</CardTitle>
        <CardDescription>
          Reapareceu: um agente encontrou de novo um achado já registrado (o problema continua). Não
          reapareceu: achado da execução anterior, de um especialista que rodou aqui, que não foi
          visto de novo — não prova que foi corrigido.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p>
          <strong>{c.newCount}</strong> novo(s) · <strong>{c.recurring.length}</strong>{' '}
          reapareceu(ram)
          {c.previousRequestId && (
            <>
              {' '}
              · <strong>{c.notSeenAgain.length}</strong> não reapareceu(ram) desde a{' '}
              <Link
                to={`/admin/agentic/solicitacoes/${c.previousRequestId}`}
                className="text-primary underline-offset-4 hover:underline"
              >
                execução anterior
              </Link>
            </>
          )}
        </p>
        {c.recurring.length > 0 && (
          <div>
            <p className="font-medium">Reapareceram</p>
            <EarlierList items={c.recurring} />
          </div>
        )}
        {c.notSeenAgain.length > 0 && (
          <div>
            <p className="font-medium">Não reapareceram</p>
            <EarlierList items={c.notSeenAgain} />
          </div>
        )}
      </CardContent>
    </Card>
  );
}
