import {
  AGENT_OPS_LIMITS,
  AGENT_SEVERITY_LABELS,
  type AgentDefinitionView,
  type AgentToolView,
  type AgentOpsConfigView,
  type AgentOpsOverview,
  type AgentRequestDetail,
  type AgentRequestSummary,
  Permission,
  SEVERITY_ORDER,
  isActiveAgentRequest,
} from '@creditflow/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bot, ListChecks, Send, Sparkles } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { toast } from 'sonner';
import { ErrorState } from '@/app/pages/ErrorState';
import { PageHeader } from '@/components/page-header';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button, buttonVariants } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { TBody, TD, TH, THead, TR, Table } from '@/components/ui/table';
import { useCurrentUser } from '@/features/auth/auth-api';
import { ApiError, api, errorMessage } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { EXAMPLE_REQUEST, ERROR_LABELS, agentOpsKeys, duration, elapsed, usd } from './labels';
import { RequestStatusBadge } from './shared';

/**
 * Agentic Operations (ADR-0013): admin area to ask the orchestrator for an
 * analysis of the project and follow executions. Analysis only — agents read
 * the repository and record recommendations; humans decide on them.
 */
export function AgenticOpsPage() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { data: me } = useCurrentUser();
  const canRequest = me?.permissions.includes(Permission.AGENT_OPS_REQUEST) ?? false;
  const [prompt, setPrompt] = useState('');
  const [confirming, setConfirming] = useState(false);

  const config = useQuery({
    queryKey: agentOpsKeys.config,
    queryFn: ({ signal }) => api.get<AgentOpsConfigView>('/agent-ops/config', { signal }),
  });
  const requests = useQuery({
    queryKey: agentOpsKeys.requests,
    queryFn: ({ signal }) => api.get<AgentRequestSummary[]>('/agent-ops/requests', { signal }),
    refetchInterval: (q) =>
      q.state.data?.some((r) => isActiveAgentRequest(r.status)) ? 3000 : false,
  });
  const overview = useQuery({
    queryKey: agentOpsKeys.overview,
    queryFn: ({ signal }) => api.get<AgentOpsOverview>('/agent-ops/overview', { signal }),
  });
  const agents = useQuery({
    queryKey: agentOpsKeys.agents,
    queryFn: ({ signal }) => api.get<AgentDefinitionView[]>('/agent-ops/agents', { signal }),
  });
  const tools = useQuery({
    queryKey: agentOpsKeys.tools,
    queryFn: ({ signal }) => api.get<AgentToolView[]>('/agent-ops/tools', { signal }),
  });
  const toolByName = new Map((tools.data ?? []).map((t) => [t.name, t]));

  const active = requests.data?.some((r) => isActiveAgentRequest(r.status)) ?? false;
  const create = useMutation({
    mutationFn: () => api.post<AgentRequestDetail>('/agent-ops/requests', { prompt }),
    onSuccess: (req) => {
      setConfirming(false);
      setPrompt('');
      toast.success('Solicitação enviada ao orquestrador.');
      void qc.invalidateQueries({ queryKey: agentOpsKeys.all });
      void navigate(`/admin/agentic/solicitacoes/${req.id}`);
    },
  });
  const promptError =
    create.error instanceof ApiError
      ? create.error.problem.errors?.find((e) => e.field === 'prompt')?.messages.join(' ')
      : undefined;
  const trimmed = prompt.trim().length;
  const cfg = config.data;
  const budgetLeft = cfg ? cfg.dailyBudgetUsd - cfg.spentTodayUsd : 0;
  const disabledReason = !cfg
    ? undefined
    : !cfg.available
      ? (cfg.reason ?? undefined)
      : active
        ? 'Aguarde a solicitação em andamento terminar.'
        : budgetLeft < cfg.maxCostUsd
          ? 'Orçamento diário insuficiente para uma nova solicitação.'
          : undefined;

  return (
    <>
      <PageHeader
        title="Agentic Operations"
        description="Agentes especialistas, coordenados por um orquestrador, analisam o projeto e propõem melhorias. Somente análise: nada é alterado automaticamente."
        actions={
          <Link
            to="/admin/agentic/recomendacoes"
            className={buttonVariants({ variant: 'outline' })}
          >
            <ListChecks aria-hidden /> Recomendações
          </Link>
        }
      />
      {cfg && !cfg.available && (
        <Alert variant="warning" title="Agentic Operations indisponível" className="mb-4">
          {cfg.reason}
        </Alert>
      )}

      <div className="space-y-6">
        <OverviewCards overview={overview.data} config={cfg} />

        {canRequest && (
          <Card>
            <CardHeader>
              <CardTitle>Nova solicitação</CardTitle>
              <CardDescription>
                Descreva em linguagem natural o que analisar. O orquestrador escolhe os
                especialistas, eles investigam o código (somente leitura) e o resultado vira um
                plano priorizado para sua decisão. Nunca inclua dados de clientes.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <Textarea
                aria-label="Solicitação"
                aria-invalid={promptError ? true : undefined}
                rows={4}
                maxLength={AGENT_OPS_LIMITS.promptMax}
                placeholder={EXAMPLE_REQUEST}
                value={prompt}
                onChange={(e) => {
                  setPrompt(e.target.value);
                  if (create.isError) create.reset();
                }}
              />
              {promptError && <p className="text-sm text-destructive">{promptError}</p>}
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  onClick={() => setConfirming(true)}
                  disabled={!!disabledReason || trimmed < AGENT_OPS_LIMITS.promptMin}
                  title={disabledReason}
                >
                  <Send aria-hidden /> Enviar ao orquestrador
                </Button>
                <Button variant="ghost" onClick={() => setPrompt(EXAMPLE_REQUEST)}>
                  <Sparkles aria-hidden /> Usar exemplo
                </Button>
                <span className="text-xs text-muted-foreground">
                  {trimmed}/{AGENT_OPS_LIMITS.promptMax}
                  {cfg &&
                    ` · teto ${usd(cfg.maxCostUsd, 2)} por solicitação · até ${cfg.maxTasks} especialistas · prazo ${duration(cfg.timeoutMs)}`}
                </span>
              </div>
              {disabledReason && cfg?.available && (
                <p className="text-xs text-muted-foreground">{disabledReason}</p>
              )}
            </CardContent>
          </Card>
        )}

        <Card>
          <CardHeader>
            <CardTitle>Histórico de execuções</CardTitle>
          </CardHeader>
          <CardContent>
            {requests.isPending ? (
              <Spinner />
            ) : requests.isError ? (
              <ErrorState error={requests.error} onRetry={() => void requests.refetch()} />
            ) : requests.data.length === 0 ? (
              <p className="text-sm text-muted-foreground">Nenhuma solicitação ainda.</p>
            ) : (
              <Table aria-label="Solicitações de Agentic Operations">
                <THead>
                  <TR>
                    <TH>Início</TH>
                    <TH>Solicitação</TH>
                    <TH>Situação</TH>
                    <TH className="text-right">Tarefas</TH>
                    <TH className="text-right">Achados</TH>
                    <TH className="text-right">Custo</TH>
                    <TH className="text-right">Duração</TH>
                  </TR>
                </THead>
                <TBody>
                  {requests.data.map((r) => (
                    <TR key={r.id}>
                      <TD className="whitespace-nowrap">{formatDateTime(r.queuedAt)}</TD>
                      <TD className="max-w-md">
                        <Link
                          to={`/admin/agentic/solicitacoes/${r.id}`}
                          className="line-clamp-2 text-primary underline-offset-4 hover:underline"
                        >
                          {r.prompt}
                        </Link>
                        <span className="text-xs text-muted-foreground">
                          {r.purpose === 'IMPLEMENTATION'
                            ? 'Implementação · '
                            : r.purpose === 'PROPOSAL'
                              ? 'Proposta de implementação · '
                              : r.purpose === 'FOLLOW_UP'
                                ? 'Aprofundamento · '
                                : ''}
                          por {r.requestedBy.name}
                        </span>
                      </TD>
                      <TD>
                        <RequestStatusBadge status={r.status} />
                        {r.errorCode && (
                          <span className="ml-1 text-xs text-muted-foreground">
                            {ERROR_LABELS[r.errorCode] ?? r.errorCode}
                          </span>
                        )}
                      </TD>
                      <TD className="text-right tabular-nums">{r.taskCount}</TD>
                      <TD className="text-right tabular-nums">{r.findingCount}</TD>
                      <TD className="text-right tabular-nums">{usd(r.costUsd)}</TD>
                      <TD className="text-right tabular-nums">
                        {elapsed(r.startedAt, r.finishedAt)}
                      </TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Bot className="size-4" aria-hidden /> Agentes registrados
            </CardTitle>
            <CardDescription>
              Catálogo fechado: o orquestrador só delega a estes especialistas, cada um com as
              ferramentas listadas. Contorno: lê o código; preenchido: lê dados agregados de
              operação (contagens, custos, decisões anteriores — nunca dados de clientes).
            </CardDescription>
          </CardHeader>
          <CardContent>
            {agents.isPending ? (
              <Spinner />
            ) : agents.isError ? (
              <ErrorState error={agents.error} onRetry={() => void agents.refetch()} />
            ) : (
              <ul className="grid gap-3 md:grid-cols-2">
                {agents.data.map((a) => (
                  <li key={a.key} className="rounded-md border p-3" data-testid={`agent-${a.key}`}>
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium">{a.name}</span>
                      <code className="text-xs text-muted-foreground">{a.version}</code>
                    </div>
                    <p className="mt-1 text-sm text-muted-foreground">{a.description}</p>
                    <div className="mt-2 flex flex-wrap gap-1">
                      {a.tools.map((t) => {
                        const view = toolByName.get(t);
                        return (
                          <Badge
                            key={t}
                            variant={view?.dataClass === 'aggregate' ? 'secondary' : 'outline'}
                            title={view?.description}
                            data-data-class={view?.dataClass}
                          >
                            {t}
                          </Badge>
                        );
                      })}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>

      <Dialog
        open={confirming}
        onOpenChange={(o) => {
          if (!o) setConfirming(false);
        }}
        title="Enviar ao orquestrador?"
        description={`O orquestrador e os especialistas (${cfg?.model ?? 'modelo de IA'}) vão ler o código do projeto e chamar a API da Anthropic. Isso tem custo, limitado a ${usd(cfg?.maxCostUsd, 2)} por solicitação (gasto de hoje: ${usd(cfg?.spentTodayUsd, 2)} de ${usd(cfg?.dailyBudgetUsd, 2)}), e pode levar alguns minutos.`}
        footer={
          <>
            <Button variant="outline" onClick={() => setConfirming(false)}>
              Voltar
            </Button>
            <Button onClick={() => create.mutate()} loading={create.isPending}>
              Confirmar
            </Button>
          </>
        }
      >
        {create.isError && !promptError && (
          <Alert variant="destructive" title={errorMessage(create.error)} />
        )}
        {promptError && <Alert variant="destructive" title={promptError} />}
      </Dialog>
    </>
  );
}

function OverviewCards({
  overview: o,
  config: c,
}: {
  overview: AgentOpsOverview | undefined;
  config: AgentOpsConfigView | undefined;
}) {
  const pending = o?.findingsByDecision.PENDING ?? 0;
  const severe = o
    ? SEVERITY_ORDER.filter((s) => o.findingsBySeverityPending[s] > 0)
        .map((s) => `${o.findingsBySeverityPending[s]} ${AGENT_SEVERITY_LABELS[s].toLowerCase()}`)
        .join(' · ')
    : '';
  const tiles: Array<[string, string, string]> = [
    [
      'Solicitações (30 dias)',
      o ? String(o.requests30d) : '—',
      o ? `${o.active} em andamento` : '',
    ],
    ['Gasto hoje', usd(o?.costTodayUsd, 2), c ? `teto diário ${usd(c.dailyBudgetUsd, 2)}` : ''],
    ['Gasto (30 dias)', usd(o?.cost30dUsd, 2), `duração média ${duration(o?.avgDurationMs30d)}`],
    ['Recomendações pendentes', o ? String(pending) : '—', severe || 'nenhuma pendente'],
  ];
  return (
    <section aria-label="Visão geral" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      {tiles.map(([label, value, hint]) => (
        <Card key={label}>
          <CardContent className="pt-4">
            <p className="text-xs text-muted-foreground">{label}</p>
            <p className="text-2xl font-semibold tabular-nums">{value}</p>
            <p className="text-xs text-muted-foreground">{hint}</p>
          </CardContent>
        </Card>
      ))}
    </section>
  );
}
