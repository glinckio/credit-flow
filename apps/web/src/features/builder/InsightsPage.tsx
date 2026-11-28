import {
  type BuilderInsight,
  type BuilderRun,
  INSIGHT_CATEGORY_LABELS,
  INSIGHT_PRIORITY_LABELS,
  type InsightStatus,
} from '@creditflow/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Lightbulb, RotateCcw, Sparkles, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { ErrorState } from '@/app/pages/ErrorState';
import { PageHeader } from '@/components/page-header';
import { Alert } from '@/components/ui/alert';
import { Badge, type BadgeProps } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog } from '@/components/ui/dialog';
import { Select } from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';
import { TBody, TD, TH, THead, TR, Table } from '@/components/ui/table';
import { api, errorMessage } from '@/lib/api';
import { formatDateTime } from '@/lib/format';

interface BuilderConfig {
  available: boolean;
  reason: string | null;
  model: string;
  maxCostUsd: number;
}

const RUN_STATUS: Record<BuilderRun['status'], [string, BadgeProps['variant']]> = {
  QUEUED: ['Na fila', 'secondary'],
  RUNNING: ['Analisando o projeto', 'secondary'],
  SUCCEEDED: ['Concluída', 'success'],
  FAILED: ['Falhou', 'destructive'],
};
const ERRORS: Record<string, string> = {
  'no-insights': 'nenhum insight registrado',
  'provider-error': 'falha ao chamar o modelo',
  refused: 'o modelo recusou a solicitação',
  interrupted: 'interrompida (a API reiniciou)',
  'source-unavailable': 'código-fonte indisponível',
  'internal-error': 'erro interno',
};
const PRIORITY_VARIANT: Record<BuilderInsight['priority'], BadgeProps['variant']> = {
  HIGH: 'destructive',
  MEDIUM: 'warning',
  LOW: 'secondary',
};
const STATUS_FILTERS: Array<[InsightStatus | 'ALL', string]> = [
  ['NEW', 'Novos'],
  ['ACCEPTED', 'Aceitos'],
  ['DISMISSED', 'Descartados'],
  ['ALL', 'Todos'],
];

const keys = {
  config: ['builder', 'config'] as const,
  runs: ['builder', 'runs'] as const,
  insights: (status: string) => ['builder', 'insights', status] as const,
};
const isActive = (r: BuilderRun) => r.status === 'QUEUED' || r.status === 'RUNNING';
const usd = (v: string | null) => (v === null ? '—' : `US$ ${Number(v).toFixed(4)}`);

/**
 * Builder insights (ADR-0012): an agent reads the project's source code and
 * suggests improvements. Admin only. Generating costs money (model calls),
 * so the button asks for confirmation and shows the cost ceiling.
 */
export function InsightsPage() {
  const qc = useQueryClient();
  const [filter, setFilter] = useState<InsightStatus | 'ALL'>('NEW');
  const [confirming, setConfirming] = useState(false);

  const config = useQuery({
    queryKey: keys.config,
    queryFn: ({ signal }) => api.get<BuilderConfig>('/builder/config', { signal }),
  });
  const runs = useQuery({
    queryKey: keys.runs,
    queryFn: ({ signal }) => api.get<BuilderRun[]>('/builder/runs', { signal }),
    refetchInterval: (q) => (q.state.data?.some(isActive) ? 3000 : false),
  });
  const insights = useQuery({
    queryKey: keys.insights(filter),
    queryFn: ({ signal }) =>
      api.get<BuilderInsight[]>('/builder/insights', {
        query: { status: filter === 'ALL' ? undefined : filter },
        signal,
      }),
  });
  const active = runs.data?.some(isActive) ?? false;
  const lastFinished = runs.data?.find((r) => !isActive(r))?.id;
  // A run that just finished brings new insights.
  useEffect(() => {
    if (lastFinished) void qc.invalidateQueries({ queryKey: ['builder', 'insights'] });
  }, [lastFinished, qc]);

  const start = useMutation({
    mutationFn: () => api.post<BuilderRun>('/builder/runs'),
    onSuccess: () => {
      setConfirming(false);
      toast.success('O builder começou a analisar o projeto.');
      void qc.invalidateQueries({ queryKey: keys.runs });
    },
  });

  return (
    <>
      <PageHeader
        title="Insights do Builder"
        description="Sugestões de melhoria geradas por um agente de IA que lê o código do projeto (somente leitura)."
        actions={
          <Button
            onClick={() => setConfirming(true)}
            disabled={!config.data?.available || active}
            title={config.data?.reason ?? (active ? 'Aguarde a análise em andamento' : undefined)}
          >
            <Sparkles aria-hidden /> Gerar insights
          </Button>
        }
      />
      {config.data && !config.data.available && (
        <Alert variant="warning" title="Builder indisponível" className="mb-4">
          {config.data.reason}
        </Alert>
      )}

      <div className="space-y-6">
        <Card>
          <CardHeader>
            <CardTitle>Execuções</CardTitle>
          </CardHeader>
          <CardContent>
            {runs.isPending ? (
              <Spinner />
            ) : runs.isError ? (
              <ErrorState error={runs.error} onRetry={() => void runs.refetch()} />
            ) : runs.data.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                Nenhuma execução ainda. Use “Gerar insights” aqui ou o comando /builder.
              </p>
            ) : (
              <Table aria-label="Execuções do builder">
                <THead>
                  <TR>
                    <TH>Início</TH>
                    <TH>Origem</TH>
                    <TH>Situação</TH>
                    <TH className="text-right">Insights</TH>
                    <TH className="text-right">Custo</TH>
                    <TH>Resumo</TH>
                  </TR>
                </THead>
                <TBody>
                  {runs.data.map((r) => (
                    <TR key={r.id}>
                      <TD className="whitespace-nowrap">{formatDateTime(r.queuedAt)}</TD>
                      <TD>
                        {r.trigger === 'WEB' ? `Web (${r.requestedBy?.name ?? '—'})` : '/builder'}
                      </TD>
                      <TD>
                        <Badge variant={RUN_STATUS[r.status][1]}>{RUN_STATUS[r.status][0]}</Badge>
                        {r.errorCode && (
                          <span className="ml-1 text-xs text-muted-foreground">
                            {ERRORS[r.errorCode] ?? r.errorCode}
                          </span>
                        )}
                      </TD>
                      <TD className="text-right tabular-nums">{r.insightCount}</TD>
                      <TD className="text-right tabular-nums">{usd(r.costUsd)}</TD>
                      <TD className="max-w-md text-xs text-muted-foreground">{r.summary ?? '—'}</TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            )}
          </CardContent>
        </Card>

        <section aria-labelledby="insights-title" className="space-y-3">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <h2 id="insights-title" className="flex items-center gap-2 text-base font-semibold">
              <Lightbulb className="size-4" aria-hidden /> Insights
            </h2>
            <label className="text-xs text-muted-foreground">
              Mostrar
              <Select
                aria-label="Filtrar insights"
                className="mt-1"
                value={filter}
                onChange={(e) => setFilter(e.target.value as InsightStatus | 'ALL')}
              >
                {STATUS_FILTERS.map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </Select>
            </label>
          </div>
          {insights.isPending ? (
            <Spinner />
          ) : insights.isError ? (
            <ErrorState error={insights.error} onRetry={() => void insights.refetch()} />
          ) : insights.data.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nenhum insight neste filtro.</p>
          ) : (
            <ul className="space-y-3">
              {insights.data.map((i) => (
                <InsightCard key={i.id} insight={i} />
              ))}
            </ul>
          )}
        </section>
      </div>

      <Dialog
        open={confirming}
        onOpenChange={(o) => {
          if (!o) {
            setConfirming(false);
            start.reset();
          }
        }}
        title="Gerar insights agora?"
        description={`O agente (${config.data?.model ?? 'modelo de IA'}) vai ler o código do projeto e chamar a API da Anthropic. Isso tem custo, limitado a US$ ${config.data?.maxCostUsd.toFixed(2) ?? '—'} por execução, e leva alguns minutos.`}
        footer={
          <>
            <Button variant="outline" onClick={() => setConfirming(false)}>
              Voltar
            </Button>
            <Button onClick={() => start.mutate()} loading={start.isPending}>
              Confirmar
            </Button>
          </>
        }
      >
        {start.isError && <Alert variant="destructive" title={errorMessage(start.error)} />}
      </Dialog>
    </>
  );
}

function InsightCard({ insight: i }: { insight: BuilderInsight }) {
  const qc = useQueryClient();
  const review = useMutation({
    mutationFn: (status: InsightStatus) =>
      api.patch<BuilderInsight>(`/builder/insights/${i.id}`, { status }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['builder', 'insights'] }),
    onError: (err) => toast.error(errorMessage(err)),
  });
  return (
    <li className="rounded-lg border bg-card p-4 shadow-xs" data-testid={`insight-${i.id}`}>
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant={PRIORITY_VARIANT[i.priority]}>
          Prioridade {INSIGHT_PRIORITY_LABELS[i.priority].toLowerCase()}
        </Badge>
        <Badge variant="outline">{INSIGHT_CATEGORY_LABELS[i.category]}</Badge>
        <span className="text-xs text-muted-foreground">{i.area}</span>
      </div>
      <h3 className="mt-2 font-semibold">{i.title}</h3>
      <dl className="mt-2 space-y-2 text-sm">
        <div>
          <dt className="font-medium">Hoje</dt>
          <dd className="text-muted-foreground">{i.description}</dd>
        </div>
        <div>
          <dt className="font-medium">Por que importa</dt>
          <dd className="text-muted-foreground">{i.rationale}</dd>
        </div>
        <div>
          <dt className="font-medium">Sugestão</dt>
          <dd>{i.suggestion}</dd>
        </div>
        {i.files.length > 0 && (
          <div>
            <dt className="font-medium">Arquivos</dt>
            <dd className="flex flex-wrap gap-1">
              {i.files.map((f) => (
                <code key={f} className="rounded bg-muted px-1.5 py-0.5 text-xs">
                  {f}
                </code>
              ))}
            </dd>
          </div>
        )}
      </dl>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {i.status === 'NEW' ? (
          <>
            <Button size="sm" onClick={() => review.mutate('ACCEPTED')} disabled={review.isPending}>
              <Check aria-hidden /> Aceitar
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => review.mutate('DISMISSED')}
              disabled={review.isPending}
            >
              <X aria-hidden /> Descartar
            </Button>
          </>
        ) : (
          <>
            <span className="text-xs text-muted-foreground">
              {i.status === 'ACCEPTED' ? 'Aceito' : 'Descartado'} por {i.reviewedBy?.name ?? '—'} em{' '}
              {formatDateTime(i.reviewedAt)}
            </span>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => review.mutate('NEW')}
              disabled={review.isPending}
            >
              <RotateCcw aria-hidden /> Reabrir
            </Button>
          </>
        )}
      </div>
    </li>
  );
}
