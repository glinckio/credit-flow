import type {
  AgentDefinitionView,
  AgentFindingView,
  AgentOpsConfigView,
  AgentOpsOverview,
  AgentRequestDetail,
} from '@creditflow/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { jsonResponse, makeUser, renderApp } from '@/test/render';

const config: AgentOpsConfigView = {
  available: true,
  reason: null,
  model: 'claude-haiku-5-5',
  maxCostUsd: 0.5,
  dailyBudgetUsd: 2,
  spentTodayUsd: 0.12,
  maxTasks: 4,
  maxTurnsPerTask: 25,
  timeoutMs: 900_000,
};

const overview: AgentOpsOverview = {
  requests30d: 3,
  byStatus30d: { SUCCEEDED: 3 },
  active: 0,
  costTodayUsd: '0.120000',
  cost30dUsd: '0.300000',
  avgDurationMs30d: 95_000,
  findingsByDecision: { PENDING: 2, APPROVED: 1, REJECTED: 0, DEFERRED: 0 },
  findingsBySeverityPending: { CRITICAL: 0, HIGH: 1, MEDIUM: 1, LOW: 0 },
};

const agents: AgentDefinitionView[] = [
  {
    key: 'security',
    name: 'Segurança',
    description: 'Procura falhas de autorização.',
    capabilities: ['RBAC'],
    tools: ['read_file', 'get_ai_metrics', 'submit_finding'],
    version: 'security-v1',
  },
];

const finding: AgentFindingView = {
  id: 'f1',
  requestId: 'r1',
  taskId: 't1',
  ref: 'F1',
  agentKey: 'security',
  title: 'Busca do builder executa regex do modelo',
  category: 'SECURITY',
  severity: 'HIGH',
  area: 'Builder',
  description: 'A ferramenta compila o padrão do modelo.',
  evidence: 'builder-agent.ts usa new RegExp(pattern).',
  recommendation: 'Usar busca literal.',
  files: ['apps/api/src/modules/builder/builder-agent.ts'],
  decision: 'PENDING',
  decisionNote: null,
  decidedBy: null,
  decidedAt: null,
  createdAt: '2026-11-28T12:05:00Z',
};

const detail: AgentRequestDetail = {
  id: 'r1',
  prompt: 'Analise a segurança do projeto e apresente um plano priorizado.',
  status: 'SUCCEEDED',
  requestedBy: { id: 'u1', name: 'Admin' },
  model: 'claude-haiku-5-5',
  maxCostUsd: '0.500000',
  costUsd: '0.031000',
  inputTokens: 50_000,
  outputTokens: 3_000,
  taskCount: 1,
  findingCount: 1,
  errorCode: null,
  cancelRequested: false,
  queuedAt: '2026-11-28T12:00:00Z',
  startedAt: '2026-11-28T12:00:01Z',
  finishedAt: '2026-11-28T12:06:01Z',
  planSource: 'MODEL',
  planSummary: 'Foco em segurança.',
  report: {
    source: 'MODEL',
    summary: 'Um risco alto no builder.',
    items: [
      {
        title: 'Eliminar regex do modelo',
        rationale: 'Pode travar a API.',
        refs: ['F1'],
        horizon: 'NOW',
        effort: 'S',
      },
    ],
  },
  tasks: [
    {
      id: 't1',
      seq: 1,
      agentKey: 'security',
      agentName: 'Segurança',
      agentVersion: 'security-v1',
      objective: 'Verifique as ferramentas dos agentes.',
      status: 'SUCCEEDED',
      stopReason: 'done',
      errorCode: null,
      summary: 'Analisei o builder.',
      turns: 3,
      inputTokens: 40_000,
      outputTokens: 2_000,
      costUsd: '0.020000',
      startedAt: '2026-11-28T12:00:05Z',
      finishedAt: '2026-11-28T12:04:05Z',
      toolCalls: [
        {
          seq: 1,
          tool: 'search_text',
          input: { query: 'RegExp', path: '.' },
          ok: true,
          outputChars: 120,
          durationMs: 8,
        },
      ],
    },
  ],
  findings: [finding],
};

type Call = { method: string; url: string; body: unknown };

function open(path: string, opts: { available?: boolean; role?: 'ADMIN' | 'ANALYST' } = {}) {
  const calls: Call[] = [];
  renderApp(path, {
    user: makeUser(opts.role ?? 'ADMIN'),
    fetch: (url, init) => {
      const method = init?.method ?? 'GET';
      calls.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (url.endsWith('/agent-ops/config'))
        return jsonResponse(
          opts.available === false
            ? {
                ...config,
                available: false,
                reason: 'Defina ANTHROPIC_API_KEY no ambiente da API.',
              }
            : config,
        );
      if (url.endsWith('/agent-ops/overview')) return jsonResponse(overview);
      if (url.endsWith('/agent-ops/agents')) return jsonResponse(agents);
      if (url.endsWith('/agent-ops/tools'))
        return jsonResponse([
          { name: 'read_file', access: 'read', dataClass: 'code', description: 'lê código' },
          {
            name: 'get_ai_metrics',
            access: 'read',
            dataClass: 'aggregate',
            description: 'métricas',
          },
        ]);
      if (url.endsWith('/agent-ops/requests') && method === 'POST')
        return jsonResponse(
          { ...detail, id: 'r2', status: 'QUEUED', tasks: [], findings: [] },
          202,
        );
      if (url.endsWith('/agent-ops/requests')) return jsonResponse([detail]);
      if (url.endsWith('/agent-ops/requests/r1') || url.endsWith('/agent-ops/requests/r2'))
        return jsonResponse(detail);
      if (url.endsWith('/agent-ops/findings/f1') && method === 'PATCH')
        return jsonResponse({ ...finding, decision: 'APPROVED' });
      if (url.includes('/agent-ops/findings')) return jsonResponse([finding]);
      return jsonResponse({ type: '/problems/not-found', title: 'x', status: 404 }, 404);
    },
  });
  return calls;
}

describe('Agentic Operations — main page', () => {
  it('shows the overview, history and agent catalogue', async () => {
    open('/admin/agentic');
    expect(await screen.findByRole('heading', { name: 'Agentic Operations' })).toBeInTheDocument();
    const table = await screen.findByRole('table', { name: 'Solicitações de Agentic Operations' });
    expect(within(table).getByText('Concluída')).toBeInTheDocument();
    expect(within(table).getByText('US$ 0.0310')).toBeInTheDocument();
    expect(within(table).getByText('6min 0s')).toBeInTheDocument();
    const agent = await screen.findByTestId('agent-security');
    expect(agent).toHaveTextContent('submit_finding');
    await waitFor(() =>
      expect(within(agent).getByText('get_ai_metrics')).toHaveAttribute(
        'data-data-class',
        'aggregate',
      ),
    );
    expect(screen.getByText('1 alta · 1 média')).toBeInTheDocument();
  });

  it('sends a request only after confirming the cost ceiling', async () => {
    const calls = open('/admin/agentic');
    const send = await screen.findByRole('button', { name: /Enviar ao orquestrador/ });
    expect(send).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: /Usar exemplo/ }));
    await waitFor(() => expect(send).toBeEnabled());
    await userEvent.click(send);
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('US$ 0.50 por solicitação');
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Confirmar' }));
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'POST')).toMatchObject({
        url: '/api/v1/agent-ops/requests',
        body: { prompt: expect.stringContaining('Analise o projeto') },
      }),
    );
    // Goes to the new request's page.
    expect(
      await screen.findByRole('heading', { name: 'Solicitação de análise' }),
    ).toBeInTheDocument();
  });

  it('explains why it is unavailable and keeps sending disabled', async () => {
    open('/admin/agentic', { available: false });
    expect(await screen.findByText('Agentic Operations indisponível')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Usar exemplo/ }));
    expect(screen.getByRole('button', { name: /Enviar ao orquestrador/ })).toBeDisabled();
  });

  it('is forbidden to analysts', async () => {
    open('/admin/agentic', { role: 'ANALYST' });
    expect(await screen.findByRole('heading', { name: 'Acesso negado' })).toBeInTheDocument();
  });
});

describe('Agentic Operations — request detail', () => {
  it('shows plan, tasks with tool trace, prioritized plan and lets an admin approve', async () => {
    const calls = open('/admin/agentic/solicitacoes/r1');
    const task = await screen.findByTestId('task-security');
    expect(task).toHaveTextContent('Verifique as ferramentas dos agentes.');
    expect(task).toHaveTextContent('search_text {"query":"RegExp","path":"."} → ok');
    expect(
      within(screen.getByRole('list', { name: 'Itens do plano priorizado' })).getByText(
        /Eliminar regex do modelo/,
      ),
    ).toBeInTheDocument();
    expect(screen.getByText(/Não autoriza/)).toBeInTheDocument();

    const card = screen.getByTestId('finding-F1');
    await userEvent.type(within(card).getByLabelText('Nota da decisão sobre F1'), 'Próxima sprint');
    await userEvent.click(within(card).getByRole('button', { name: /Aprovar/ }));
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'PATCH')).toMatchObject({
        url: '/api/v1/agent-ops/findings/f1',
        body: { decision: 'APPROVED', note: 'Próxima sprint' },
      }),
    );
  });
});

describe('Agentic Operations — recommendations', () => {
  it('lists pending recommendations by default and filters by severity', async () => {
    const calls = open('/admin/agentic/recomendacoes');
    expect(await screen.findByTestId('finding-F1')).toHaveTextContent('Severidade alta');
    expect(calls.some((c) => c.url === '/api/v1/agent-ops/findings?decision=PENDING')).toBe(true);
    await userEvent.selectOptions(screen.getByLabelText('Filtrar por severidade'), 'HIGH');
    await waitFor(() =>
      expect(
        calls.some((c) => c.url === '/api/v1/agent-ops/findings?decision=PENDING&severity=HIGH'),
      ).toBe(true),
    );
  });
});
