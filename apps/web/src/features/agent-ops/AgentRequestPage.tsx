import {
  type AgentRequestDetail,
  type AgentImplementationRunView,
  type AgentProposalView,
  IMPLEMENTATION_RUN_STATUS_LABELS,
  type ImplementationAvailabilityView,
  type AgentRunComparison,
  PROPOSAL_STATUS_LABELS,
  type ImplementationProposalStatus,
  type EarlierFindingRef,
  RECOMMENDATION_DECISION_LABELS,
  type AgentTaskView,
  PLAN_EFFORT_LABELS,
  PLAN_HORIZON_LABELS,
  Permission,
  isActiveAgentRequest,
} from '@creditflow/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Ban, Check, GitBranch, RotateCcw, X } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { toast } from 'sonner';
import { ErrorState } from '@/app/pages/ErrorState';
import { PageHeader } from '@/components/page-header';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Dialog } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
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
  const canAuthorize =
    me?.permissions.includes(Permission.AGENT_OPS_AUTHORIZE_IMPLEMENTATION) ?? false;
  const canExecute = me?.permissions.includes(Permission.AGENT_OPS_EXECUTE_IMPLEMENTATION) ?? false;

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
          <Alert
            variant="info"
            title={`${r.purpose === 'PROPOSAL' ? 'Proposta de implementação para' : 'Aprofundamento do achado'} ${r.parentFinding.ref}`}
          >
            {r.parentFinding.title} ·{' '}
            <Link
              to={`/admin/agentic/solicitacoes/${r.parentFinding.requestId}`}
              className="text-primary underline-offset-4 hover:underline"
            >
              ver solicitação de origem
            </Link>
          </Alert>
        )}

        {r.proposal && (
          <ProposalCard proposal={r.proposal} canAuthorize={canAuthorize} canExecute={canExecute} />
        )}

        {r.implementation && <ImplementationCard run={r.implementation} />}

        {r.comparison && r.purpose !== 'PROPOSAL' && <ComparisonCard comparison={r.comparison} />}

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

/** Phase 5: the implementation proposal and the separate "authorize implementation" step. */
function ProposalCard({
  proposal: p,
  canAuthorize,
  canExecute,
}: {
  proposal: AgentProposalView;
  canAuthorize: boolean;
  canExecute: boolean;
}) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [confirmingRun, setConfirmingRun] = useState(false);
  const availability = useQuery({
    queryKey: agentOpsKeys.implementationAvailability,
    queryFn: ({ signal }) =>
      api.get<ImplementationAvailabilityView>('/agent-ops/implementation/availability', { signal }),
    enabled: canExecute && p.status === 'AUTHORIZED',
  });
  const implement = useMutation({
    mutationFn: () => api.post<AgentRequestDetail>(`/agent-ops/proposals/${p.id}/implement`),
    onSuccess: (req) => {
      setConfirmingRun(false);
      toast.success('Implementação enviada ao sandbox.');
      void qc.invalidateQueries({ queryKey: agentOpsKeys.all });
      void navigate(`/admin/agentic/solicitacoes/${req.id}`);
    },
  });
  const runActive = p.latestRun && ['QUEUED', 'RUNNING'].includes(p.latestRun.status);
  const [note, setNote] = useState('');
  const decide = useMutation({
    mutationFn: (status: ImplementationProposalStatus) =>
      api.patch<AgentProposalView>(`/agent-ops/proposals/${p.id}`, {
        status,
        note: note.trim() || undefined,
      }),
    onSuccess: () => {
      setNote('');
      void qc.invalidateQueries({ queryKey: agentOpsKeys.all });
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  const stillApproved = p.finding.decision === 'APPROVED';
  const section = (title: string, items: string[]) =>
    items.length > 0 && (
      <div>
        <p className="font-medium">{title}</p>
        <ul className="ml-5 list-disc space-y-0.5">
          {items.map((t, i) => (
            <li key={i}>{t}</li>
          ))}
        </ul>
      </div>
    );
  return (
    <Card data-testid="proposal">
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          Proposta de implementação
          <Badge
            variant={
              p.status === 'AUTHORIZED'
                ? 'success'
                : p.status === 'DECLINED'
                  ? 'outline'
                  : 'secondary'
            }
          >
            {PROPOSAL_STATUS_LABELS[p.status]}
          </Badge>
          <Badge variant="outline">Esforço {PLAN_EFFORT_LABELS[p.plan.effort].toLowerCase()}</Badge>
        </CardTitle>
        <CardDescription>
          Somente texto, escrito pelo planejador de implementação a partir do código. Nada foi
          alterado.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p>{p.summary}</p>
        <div>
          <p className="font-medium">Arquivos</p>
          <ul className="space-y-1">
            {p.plan.files.map((f) => (
              <li key={f.path}>
                <code className="rounded bg-muted px-1.5 py-0.5 text-xs">{f.path}</code>{' '}
                {f.isNew && <Badge variant="outline">novo</Badge>} {f.change}
              </li>
            ))}
          </ul>
        </div>
        <div>
          <p className="font-medium">Passos</p>
          <ol className="ml-5 list-decimal space-y-0.5">
            {p.plan.steps.map((s, i) => (
              <li key={i}>{s}</li>
            ))}
          </ol>
        </div>
        {section('Testes', p.plan.tests)}
        {section('Riscos', p.plan.risks)}
        <div>
          <p className="font-medium">Como desfazer</p>
          <p className="text-muted-foreground">{p.plan.rollback}</p>
        </div>
        {section('Fora do escopo', p.plan.outOfScope)}

        <Alert variant="warning" title="Autorizar a implementação não executa nada">
          A execução é um passo separado (abaixo), feito por quem não aprovou a recomendação. Ela
          gera só um branch LOCAL para revisão humana: nada vai para o GitHub, e merge e deploy
          sempre exigirão autorizações próprias.
        </Alert>
        {p.latestRun && (
          <p className="text-sm">
            Última implementação:{' '}
            <Link
              to={`/admin/agentic/solicitacoes/${p.latestRun.requestId}`}
              className="text-primary underline-offset-4 hover:underline"
            >
              {IMPLEMENTATION_RUN_STATUS_LABELS[p.latestRun.status]}
            </Link>
            {p.latestRun.branch && (
              <>
                {' '}
                ·{' '}
                <code className="rounded bg-muted px-1.5 py-0.5 text-xs">{p.latestRun.branch}</code>
              </>
            )}
          </p>
        )}
        {canExecute && p.status === 'AUTHORIZED' && (
          <div className="space-y-1">
            <Button
              onClick={() => setConfirmingRun(true)}
              disabled={!availability.data?.available || !!runActive}
              title={availability.data?.reason ?? undefined}
            >
              <GitBranch aria-hidden /> Implementar num branch local
            </Button>
            {availability.data && !availability.data.available && (
              <p className="text-xs text-muted-foreground">{availability.data.reason}</p>
            )}
          </div>
        )}
        <Dialog
          open={confirmingRun}
          onOpenChange={(o) => {
            if (!o) {
              setConfirmingRun(false);
              implement.reset();
            }
          }}
          title="Implementar esta proposta?"
          description="O agente (Claude Agent SDK) vai editar uma cópia isolada do repositório, sem shell nem rede; typecheck, lint, testes unitários e formatação rodam num container Docker sem rede. O resultado é um commit num branch LOCAL — nada é enviado ao GitHub, nem mesclado. Tem custo, com os limites de qualquer solicitação."
          footer={
            <>
              <Button variant="outline" onClick={() => setConfirmingRun(false)}>
                Voltar
              </Button>
              <Button onClick={() => implement.mutate()} loading={implement.isPending}>
                Confirmar
              </Button>
            </>
          }
        >
          {implement.isError && (
            <Alert variant="destructive" title={errorMessage(implement.error)} />
          )}
        </Dialog>
        {p.status !== 'PROPOSED' && (
          <p className="text-xs text-muted-foreground">
            {PROPOSAL_STATUS_LABELS[p.status]} por {p.decidedBy?.name ?? '—'} em{' '}
            {formatDateTime(p.decidedAt)}
            {p.decisionNote ? ` — “${p.decisionNote}”` : ''}
          </p>
        )}
        {canAuthorize && (
          <div className="flex flex-wrap items-center gap-2">
            {p.status === 'PROPOSED' ? (
              <>
                <Input
                  aria-label="Nota da decisão sobre a proposta"
                  placeholder="Nota (opcional)"
                  maxLength={500}
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  className="h-8 max-w-xs"
                />
                <Button
                  size="sm"
                  onClick={() => decide.mutate('AUTHORIZED')}
                  disabled={decide.isPending || !stillApproved}
                  title={stillApproved ? undefined : 'A recomendação não está mais aprovada'}
                >
                  <Check aria-hidden /> Autorizar implementação
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => decide.mutate('DECLINED')}
                  disabled={decide.isPending}
                >
                  <X aria-hidden /> Recusar
                </Button>
              </>
            ) : (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => decide.mutate('PROPOSED')}
                disabled={decide.isPending}
              >
                <RotateCcw aria-hidden /> Reabrir decisão
              </Button>
            )}
            {!stillApproved && (
              <span className="text-xs text-muted-foreground">
                A recomendação {p.finding.ref} não está mais aprovada.
              </span>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

/** Phase 6: the result of an implementation — a LOCAL branch for human review. */
function ImplementationCard({ run }: { run: AgentImplementationRunView }) {
  const ok = run.status === 'SUCCEEDED';
  return (
    <Card data-testid="implementation">
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          Implementação
          <Badge
            variant={
              ok
                ? 'success'
                : run.status === 'CHECKS_FAILED'
                  ? 'warning'
                  : run.status === 'FAILED'
                    ? 'destructive'
                    : 'secondary'
            }
          >
            {IMPLEMENTATION_RUN_STATUS_LABELS[run.status]}
          </Badge>
        </CardTitle>
        <CardDescription>
          Feita numa cópia isolada; verificações num container sem rede; resultado num branch LOCAL.
          Nada foi enviado ao GitHub, mesclado ou implantado.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {run.branch && run.commitSha && (
          <div className="space-y-1">
            <p>
              Branch <code className="rounded bg-muted px-1.5 py-0.5 text-xs">{run.branch}</code> ·
              commit{' '}
              <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
                {run.commitSha.slice(0, 10)}
              </code>{' '}
              · {run.filesChanged} arquivo(s), +{run.insertions} −{run.deletions}
            </p>
            <p className="text-xs text-muted-foreground">
              Para revisar: <code>git log -p {run.branch}</code>. Se aprovar, rode os testes de
              integração e abra o PR você mesmo.
            </p>
          </div>
        )}
        {run.errorCode && <p className="text-muted-foreground">Motivo: {run.errorCode}</p>}
        {run.checks.length > 0 && (
          <ul className="space-y-1" aria-label="Verificações no sandbox">
            {run.checks.map((c) => (
              <li key={c.name}>
                <span className={c.ok ? 'text-success' : 'text-destructive'}>
                  {c.ok ? '✓' : '✗'}
                </span>{' '}
                {c.name}{' '}
                <span className="text-xs text-muted-foreground">
                  ({Math.round(c.durationMs / 1000)}s)
                </span>
                {!c.ok && c.outputTail && (
                  <details>
                    <summary className="cursor-pointer text-xs text-muted-foreground">
                      Saída
                    </summary>
                    <pre className="max-h-64 overflow-auto rounded bg-muted p-2 text-xs whitespace-pre-wrap">
                      {c.outputTail}
                    </pre>
                  </details>
                )}
              </li>
            ))}
          </ul>
        )}
        {run.diffStat && (
          <pre className="overflow-auto rounded bg-muted p-2 text-xs">{run.diffStat}</pre>
        )}
        {run.patch && (
          <details>
            <summary className="cursor-pointer text-xs text-muted-foreground">
              Diff completo
            </summary>
            <pre className="max-h-[32rem] overflow-auto rounded bg-muted p-2 text-xs">
              {run.patch}
            </pre>
          </details>
        )}
        <p className="text-xs text-muted-foreground">
          Testes de integração (Postgres) e E2E não rodam no sandbox: rode-os antes de abrir o PR.
        </p>
      </CardContent>
    </Card>
  );
}
