import type { BuilderInsight, BuilderRun } from '@creditflow/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { jsonResponse, makeUser, renderApp } from '@/test/render';

const run: BuilderRun = {
  id: 'r1',
  trigger: 'CLI',
  status: 'SUCCEEDED',
  requestedBy: null,
  model: 'claude-haiku-5-5',
  inputTokens: 90_000,
  outputTokens: 6_000,
  costUsd: '0.012000',
  errorCode: null,
  summary: 'Analisei README, docs e o módulo de IA.',
  insightCount: 1,
  queuedAt: '2026-11-27T12:00:00Z',
  startedAt: '2026-11-27T12:00:01Z',
  finishedAt: '2026-11-27T12:03:00Z',
};

const insight: BuilderInsight = {
  id: 'i1',
  runId: 'r1',
  title: 'Busca de solicitações por CPF',
  category: 'FEATURE',
  priority: 'HIGH',
  area: 'Solicitações',
  description: 'Hoje a busca aceita só código e nome.',
  rationale: 'Clientes informam o CPF no atendimento.',
  suggestion: 'Aceitar CPF no filtro q de /applications.',
  files: ['apps/api/src/modules/applications/applications.service.ts'],
  status: 'NEW',
  reviewedBy: null,
  reviewedAt: null,
  createdAt: '2026-11-27T12:03:00Z',
};

function open(available = true) {
  const calls: { method: string; url: string; body: unknown }[] = [];
  renderApp('/admin/insights', {
    user: makeUser('ADMIN'),
    fetch: (url, init) => {
      const method = init?.method ?? 'GET';
      calls.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (url.endsWith('/builder/config'))
        return jsonResponse({
          available,
          reason: available ? null : 'Defina ANTHROPIC_API_KEY no ambiente da API.',
          model: 'claude-haiku-5-5',
          maxCostUsd: 0.3,
        });
      if (url.endsWith('/builder/runs') && method === 'POST')
        return jsonResponse({ ...run, id: 'r2', status: 'QUEUED', trigger: 'WEB' }, 202);
      if (url.endsWith('/builder/runs')) return jsonResponse([run]);
      if (url.includes('/builder/insights/i1'))
        return jsonResponse({ ...insight, status: 'ACCEPTED' });
      if (url.includes('/builder/insights')) return jsonResponse([insight]);
      return jsonResponse({ type: '/problems/not-found', title: 'x', status: 404 }, 404);
    },
  });
  return calls;
}

describe('builder insights page', () => {
  it('lists runs and insights, and accepts an insight', async () => {
    const calls = open();
    const card = await screen.findByTestId('insight-i1');
    expect(card).toHaveTextContent('Prioridade alta');
    expect(card).toHaveTextContent('Nova funcionalidade');
    expect(card).toHaveTextContent('applications.service.ts');
    expect(
      within(screen.getByRole('table', { name: 'Execuções do builder' })).getByText('US$ 0.0120'),
    ).toBeInTheDocument();
    expect(calls.some((c) => c.url === '/api/v1/builder/insights?status=NEW')).toBe(true);

    await userEvent.click(within(card).getByRole('button', { name: /Aceitar/ }));
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'PATCH')).toMatchObject({
        url: '/api/v1/builder/insights/i1',
        body: { status: 'ACCEPTED' },
      }),
    );
  });

  it('asks for confirmation, showing the cost ceiling, before generating', async () => {
    const calls = open();
    await userEvent.click(await screen.findByRole('button', { name: /Gerar insights/ }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('US$ 0.30 por execução');
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Confirmar' }));
    await waitFor(() =>
      expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/builder/runs'))).toBe(true),
    );
  });

  it('explains why generating is unavailable', async () => {
    open(false);
    expect(await screen.findByText('Builder indisponível')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Gerar insights/ })).toBeDisabled();
  });

  it('is denied to analysts', async () => {
    renderApp('/admin/insights', { user: makeUser('ANALYST') });
    expect(await screen.findByRole('heading', { name: 'Acesso negado' })).toBeInTheDocument();
  });
});
