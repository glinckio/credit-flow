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
  recurrenceCount: 2,
  proposal: null,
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
  parentFinding: null,
  purpose: 'ANALYSIS',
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
  comparison: {
    previousRequestId: 'r0',
    newCount: 1,
    recurring: [
      {
        id: 'f0',
        requestId: 'r0',
        ref: 'F4',
        title: 'Lease sem renovação',
        severity: 'MEDIUM',
        decision: 'APPROVED',
      },
    ],
    notSeenAgain: [],
  },
  proposal: null,
  implementation: null,
};

const proposalDetail: AgentRequestDetail = {
  ...detail,
  id: 'r3',
  purpose: 'PROPOSAL',
  parentFinding: { id: 'f1', requestId: 'r1', ref: 'F1', title: finding.title },
  report: null,
  findings: [],
  comparison: null,
  proposal: {
    id: 'p1',
    requestId: 'r3',
    findingId: 'f1',
    finding: { ref: 'F1', title: finding.title, requestId: 'r1', decision: 'APPROVED' },
    summary: 'Trocar a regex do modelo por busca literal.',
    plan: {
      files: [
        {
          path: 'apps/api/src/common/ai/repository-sandbox.ts',
          change: 'Só searchText.',
          isNew: false,
        },
      ],
      steps: ['Remover search.', 'Adicionar teste.'],
      tests: ['Padrão patológico retorna rápido.'],
      risks: ['Nenhum consumidor externo.'],
      rollback: 'Reverter o commit.',
      outOfScope: [],
      effort: 'S',
    },
    status: 'PROPOSED',
    decisionNote: null,
    decidedBy: null,
    decidedAt: null,
    createdAt: '2026-11-28T13:00:00Z',
    latestRun: null,
  },
};

const authorizedDetail: AgentRequestDetail = {
  ...proposalDetail,
  id: 'r5',
  proposal: {
    ...proposalDetail.proposal!,
    status: 'AUTHORIZED',
    decidedBy: { id: 'u2', name: 'Admin B' },
    decidedAt: '2026-11-28T14:00:00Z',
  },
};

const implementationDetail: AgentRequestDetail = {
  ...detail,
  id: 'r4',
  purpose: 'IMPLEMENTATION',
  parentFinding: { id: 'f1', requestId: 'r1', ref: 'F1', title: finding.title },
  report: null,
  findings: [],
  comparison: null,
  implementation: {
    id: 'i1',
    requestId: 'r4',
    proposalId: 'p1',
    status: 'CHECKS_FAILED',
    branch: 'agent/impl-f1-abcd1234',
    baseCommit: 'a'.repeat(40),
    commitSha: 'b'.repeat(40),
    filesChanged: 2,
    insertions: 30,
    deletions: 4,
    diffStat: ' 2 files changed, 30 insertions(+), 4 deletions(-)',
    patch: 'diff --git a/x b/x\n+novo',
    checks: [
      { name: 'typecheck', ok: true, exitCode: 0, durationMs: 40_000, outputTail: '' },
      {
        name: 'lint',
        ok: false,
        exitCode: 1,
        durationMs: 9_000,
        outputTail: 'no-unused-vars em x.ts',
      },
    ],
    errorCode: null,
    createdAt: '2026-11-28T15:00:00Z',
    finishedAt: '2026-11-28T15:10:00Z',
  },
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
      if (url.endsWith('/agent-ops/requests/r2'))
        return jsonResponse({
          ...detail,
          id: 'r2',
          parentFinding: { id: 'f1', requestId: 'r1', ref: 'F1', title: finding.title },
        });
      if (url.endsWith('/agent-ops/requests/r1')) return jsonResponse(detail);
      if (url.endsWith('/agent-ops/findings/f1/propose') && method === 'POST')
        return jsonResponse({ ...detail, id: 'r3', status: 'QUEUED', purpose: 'PROPOSAL' }, 202);
      if (url.endsWith('/agent-ops/requests/r3')) return jsonResponse(proposalDetail);
      if (url.endsWith('/agent-ops/implementation/availability'))
        return jsonResponse({
          available: true,
          reason: null,
          sandboxImage: 'creditflow-agent-sandbox:abc',
        });
      if (url.endsWith('/agent-ops/requests/r4')) return jsonResponse(implementationDetail);
      if (url.endsWith('/agent-ops/requests/r5')) return jsonResponse(authorizedDetail);
      if (url.endsWith('/agent-ops/proposals/p1/implement') && method === 'POST')
        return jsonResponse({ ...implementationDetail, status: 'QUEUED' }, 202);
      if (url.endsWith('/agent-ops/proposals/p1') && method === 'PATCH')
        return jsonResponse({ ...proposalDetail.proposal, status: 'AUTHORIZED' });
      if (url.includes('/agent-ops/findings') && url.includes('APPROVED'))
        return jsonResponse([{ ...finding, decision: 'APPROVED' }]);
      if (url.endsWith('/agent-ops/findings/f1/investigate') && method === 'POST')
        return jsonResponse(
          {
            ...detail,
            id: 'r2',
            status: 'QUEUED',
            parentFinding: { id: 'f1', requestId: 'r1', ref: 'F1', title: finding.title },
          },
          202,
        );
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

describe('Agentic Operations — follow-ups and comparison (Phase 4)', () => {
  it('shows recurrences and the comparison with the previous execution', async () => {
    open('/admin/agentic/solicitacoes/r1');
    const comparison = await screen.findByTestId('comparison');
    expect(comparison).toHaveTextContent('1 novo(s) · 1 reapareceu(ram)');
    expect(comparison).toHaveTextContent('F4 Lease sem renovação (aprovada)');
    expect(screen.getByTestId('finding-F1')).toHaveTextContent('Reapareceu em 2 análises');
  });

  it('deepens a finding only after confirming, sending the optional question', async () => {
    const calls = open('/admin/agentic/recomendacoes');
    const card = await screen.findByTestId('finding-F1');
    await userEvent.click(within(card).getByRole('button', { name: /Investigar mais/ }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.type(
      within(dialog).getByLabelText('Pergunta para o aprofundamento'),
      'Qual o pior caso?',
    );
    expect(calls.some((c) => c.url.endsWith('/investigate'))).toBe(false);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Confirmar' }));
    await waitFor(() =>
      expect(calls.find((c) => c.url.endsWith('/investigate'))).toMatchObject({
        method: 'POST',
        body: { question: 'Qual o pior caso?' },
      }),
    );
    expect(await screen.findByText('Aprofundamento do achado F1')).toBeInTheDocument();
  });

  it('hides "Investigar mais" without the request permission', async () => {
    renderApp('/admin/agentic/recomendacoes', {
      user: makeUser('ADMIN', { permissions: ['agent_ops.read', 'agent_ops.review'] as never }),
      fetch: (url) =>
        url.includes('/agent-ops/findings')
          ? jsonResponse([finding])
          : jsonResponse({ type: '/problems/x', title: 'x', status: 404 }, 404),
    });
    const card = await screen.findByTestId('finding-F1');
    expect(within(card).queryByRole('button', { name: /Investigar mais/ })).toBeNull();
  });
});

describe('Agentic Operations — implementation proposals (Phase 5)', () => {
  it('offers a proposal only for approved recommendations, after confirming', async () => {
    const calls = open('/admin/agentic/recomendacoes');
    // Pending: no proposal button.
    const pending = await screen.findByTestId('finding-F1');
    expect(within(pending).queryByRole('button', { name: /Gerar proposta/ })).toBeNull();
    await userEvent.selectOptions(screen.getByLabelText('Filtrar por decisão'), 'APPROVED');
    const approved = await screen.findByTestId('finding-F1');
    await waitFor(() => expect(approved).toHaveTextContent('Aprovada'));
    await userEvent.click(
      within(screen.getByTestId('finding-F1')).getByRole('button', { name: /Gerar proposta/ }),
    );
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('nada é alterado no código');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Confirmar' }));
    await waitFor(() =>
      expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/f1/propose'))).toBe(true),
    );
    expect(await screen.findByTestId('proposal')).toBeInTheDocument();
  });

  it('shows the proposal and authorizes implementation as a separate, explained step', async () => {
    const calls = open('/admin/agentic/solicitacoes/r3');
    const card = await screen.findByTestId('proposal');
    expect(card).toHaveTextContent('Aguardando autorização');
    expect(card).toHaveTextContent('repository-sandbox.ts');
    expect(card).toHaveTextContent('Autorizar a implementação não executa nada');
    expect(screen.getByText('Proposta de implementação para F1')).toBeInTheDocument();
    await userEvent.click(within(card).getByRole('button', { name: /Autorizar implementação/ }));
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'PATCH')).toMatchObject({
        url: '/api/v1/agent-ops/proposals/p1',
        body: { status: 'AUTHORIZED' },
      }),
    );
  });
});

describe('Agentic Operations — implementation (Phase 6)', () => {
  it('starts an authorized proposal only after confirming that the result is a local branch', async () => {
    const calls = open('/admin/agentic/solicitacoes/r5');
    const card = await screen.findByTestId('proposal');
    const button = await within(card).findByRole('button', {
      name: /Implementar num branch local/,
    });
    await waitFor(() => expect(button).toBeEnabled());
    await userEvent.click(button);
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('branch LOCAL');
    expect(dialog).toHaveTextContent('sem rede');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Confirmar' }));
    await waitFor(() =>
      expect(
        calls.some((c) => c.method === 'POST' && c.url.endsWith('/proposals/p1/implement')),
      ).toBe(true),
    );
    expect(await screen.findByTestId('implementation')).toBeInTheDocument();
  });

  it('shows the branch, the checks with failing output and the diff', async () => {
    open('/admin/agentic/solicitacoes/r4');
    const card = await screen.findByTestId('implementation');
    expect(card).toHaveTextContent('Branch local com verificações falhando');
    expect(card).toHaveTextContent('agent/impl-f1-abcd1234');
    expect(card).toHaveTextContent('+30 −4');
    expect(card).toHaveTextContent('Nada foi enviado ao GitHub');
    expect(within(card).getByRole('list', { name: 'Verificações no sandbox' })).toHaveTextContent(
      '✗ lint',
    );
    expect(card).toHaveTextContent('no-unused-vars em x.ts');
  });

  it('does not offer execution without the permission', async () => {
    renderApp('/admin/agentic/solicitacoes/r5', {
      user: makeUser('ADMIN', {
        permissions: ['agent_ops.read', 'agent_ops.authorize_implementation'] as never,
      }),
      fetch: (url) =>
        url.endsWith('/agent-ops/requests/r5')
          ? jsonResponse(authorizedDetail)
          : jsonResponse({ type: '/problems/x', title: 'x', status: 404 }, 404),
    });
    const card = await screen.findByTestId('proposal');
    expect(within(card).queryByRole('button', { name: /Implementar/ })).toBeNull();
  });
});
