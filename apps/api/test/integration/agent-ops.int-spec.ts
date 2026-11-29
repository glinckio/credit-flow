import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type Anthropic from '@anthropic-ai/sdk';
import { ACTIVE_AGENT_REQUEST_STATUSES, Role, cpfCheckDigits } from '@creditflow/shared';
import { Test } from '@nestjs/testing';
import { AppModule } from '../../src/app.module.js';
import { Prisma } from '../../src/generated/prisma/client.js';
import { AgentDataService } from '../../src/modules/agent-ops/agent-data.service.js';
import {
  AGENT_OPS_CLIENT,
  IMPLEMENTATION_RUNTIME,
} from '../../src/modules/agent-ops/agent-ops.settings.js';
import type { ImplementationRuntime } from '../../src/modules/agent-ops/implementation/executor.js';
import { GitWorkspace } from '../../src/modules/agent-ops/implementation/workspace.js';
import { AgentOpsWorker } from '../../src/modules/agent-ops/agent-ops.worker.js';
import { type TestApp, createTestApp, signedIn } from '../helpers/app.js';
import { resetDatabase } from '../helpers/database.js';

type Params = Anthropic.MessageCreateParamsNonStreaming;
type Reply = {
  stop_reason: string;
  usage: { input_tokens: number; output_tokens: number };
  content: unknown[];
};

const usage = { input_tokens: 1_500, output_tokens: 200 };
const json = (v: unknown): Reply => ({
  stop_reason: 'end_turn',
  usage,
  content: [{ type: 'text', text: JSON.stringify(v) }],
});
const tool = (name: string, input: unknown): Reply => ({
  stop_reason: 'tool_use',
  usage,
  content: [{ type: 'tool_use', id: `t-${name}-${Math.random()}`, name, input }],
});
const done = (text: string): Reply => ({
  stop_reason: 'end_turn',
  usage,
  content: [{ type: 'text', text }],
});

const systemText = (p: Params) =>
  typeof p.system === 'string' ? p.system : (p.system ?? []).map((b) => b.text).join('\n');
const kind = (p: Params) =>
  p.output_config?.format
    ? systemText(p).includes('Você é o orquestrador')
      ? 'plan'
      : 'report'
    : systemText(p).includes('planejador de implementação')
      ? 'planner'
      : (/Foco: ([^\s.]+)/.exec(systemText(p))?.[1] ?? 'unknown');
const turn = (p: Params) => p.messages.filter((m) => m.role === 'assistant').length;

const finding = (over: Record<string, unknown> = {}) => ({
  title: 'Busca do builder executa regex do modelo',
  category: 'SECURITY',
  severity: 'HIGH',
  area: 'Builder',
  description:
    'A ferramenta search_code compila o padrão recebido do modelo e o executa sobre todo o repositório.',
  evidence:
    'apps/api/src/common/ai/repository-sandbox.ts usa new RegExp(pattern) no método search.',
  recommendation:
    'Trocar por busca literal, como a ferramenta search_text do Agentic Operations, ou motor linear.',
  files: ['apps/api/src/common/ai/repository-sandbox.ts', '.env'],
  ...over,
});

/** Scripted model: plan → security (search + finding) → performance (read + finding) → report. */
function happyScript() {
  return (p: Params): Reply => {
    switch (kind(p)) {
      case 'plan':
        return json({
          summary: 'Segurança e desempenho, em sequência.',
          tasks: [
            {
              agent: 'security',
              objective:
                'Verifique as ferramentas dos agentes e a execução de entrada controlada por modelo.',
            },
            {
              agent: 'performance',
              objective:
                'Verifique consultas sem índice e listas carregadas por completo no módulo de métricas.',
            },
            {
              agent: 'shell',
              objective: 'Execute comandos no servidor para medir o desempenho real.',
            },
          ],
        });
      case 'segurança':
        return [
          tool('search_text', { query: 'new RegExp(pattern' }),
          tool('submit_finding', finding()),
          done('Analisei as ferramentas do builder.'),
        ][turn(p)]!;
      case 'desempenho':
        return [
          tool('read_file', { path: 'README.md', endLine: 5 }),
          tool(
            'submit_finding',
            finding({
              title: 'Métricas agregadas calculadas em memória',
              category: 'PERFORMANCE',
              severity: 'LOW',
              area: 'Métricas de IA',
              files: ['README.md'],
            }),
          ),
          done('Analisei o README.'),
        ][turn(p)]!;
      case 'report':
        return json({
          summary: 'Um risco alto de segurança no builder e um ajuste de desempenho.',
          items: [
            {
              title: 'Eliminar regex do modelo',
              rationale: 'A regex pode travar o event loop da API.',
              refs: ['F1'],
              horizon: 'NOW',
              effort: 'S',
            },
            {
              title: 'Agregar métricas no banco',
              rationale: 'Evita carregar execuções em memória à medida que crescem.',
              refs: ['F2'],
              horizon: 'LATER',
              effort: 'M',
            },
          ],
        });
      default:
        throw new Error(`unexpected call: ${kind(p)}`);
    }
  };
}

const PROMPT =
  'Analise o projeto, identifique oportunidades de melhoria na arquitetura, segurança e performance, investigue os problemas encontrados e apresente um plano priorizado.';

describe('agentic operations (integration)', () => {
  let t: TestApp;
  let script: (p: Params) => Reply | Promise<Reply>;
  const calls: Params[] = [];

  beforeAll(async () => {
    t = await createTestApp((b) =>
      b.overrideProvider(AGENT_OPS_CLIENT).useValue({
        messages: {
          create: async (p: Params) => {
            calls.push(structuredClone(p));
            return script(p);
          },
        },
      }),
    );
  });
  beforeEach(async () => {
    await resetDatabase(t.prisma);
    calls.length = 0;
    script = happyScript();
  });
  afterAll(async () => {
    await t?.close();
  });
  const worker = () => t.app.get(AgentOpsWorker);

  it('plans, delegates to specialists, traces tools, consolidates and lets an admin decide', async () => {
    const admin = await signedIn(t, Role.ADMIN);
    const cfg = (await admin.http.get('/api/v1/agent-ops/config').expect(200)).body;
    expect(cfg).toMatchObject({ available: true, model: 'claude-haiku-5-5', maxCostUsd: 0.5 });

    const created = await admin.http
      .post('/api/v1/agent-ops/requests', { prompt: PROMPT })
      .expect(202);
    expect(created.body).toMatchObject({ status: 'QUEUED', requestedBy: { id: admin.user.id } });
    expect(calls).toHaveLength(0); // the HTTP request only enqueues

    expect(await worker().runOnce()).toBe(created.body.id);
    const detail = (
      await admin.http.get(`/api/v1/agent-ops/requests/${created.body.id}`).expect(200)
    ).body;
    expect(detail).toMatchObject({
      status: 'SUCCEEDED',
      planSource: 'MODEL',
      taskCount: 2,
      findingCount: 2,
      report: { source: 'MODEL', items: [{ refs: ['F1'] }, { refs: ['F2'] }] },
    });
    expect(Number(detail.costUsd)).toBeGreaterThan(0);
    // The unknown "shell" agent proposed by the model was dropped.
    expect(
      detail.tasks.map((x: { agentKey: string; status: string }) => [x.agentKey, x.status]),
    ).toEqual([
      ['security', 'SUCCEEDED'],
      ['performance', 'SUCCEEDED'],
    ]);
    expect(detail.tasks[0].toolCalls).toEqual([
      expect.objectContaining({
        seq: 1,
        tool: 'search_text',
        ok: true,
        input: { query: 'new RegExp(pattern', path: '.' },
      }),
      expect.objectContaining({ seq: 2, tool: 'submit_finding', ok: true }),
    ]);
    const [f1, f2] = detail.findings;
    expect(f1).toMatchObject({
      ref: 'F1',
      severity: 'HIGH',
      agentKey: 'security',
      decision: 'PENDING',
      files: ['apps/api/src/common/ai/repository-sandbox.ts'], // .env never visible
    });
    expect(f2).toMatchObject({ ref: 'F2', severity: 'LOW' });

    // Each specialist got exactly the registry tools and the request marked as data.
    const specialist = calls.find((c) => kind(c) === 'segurança')!;
    expect(specialist.tools!.map((x) => (x as { name: string }).name)).toEqual([
      'list_dir',
      'read_file',
      'search_text',
      'get_previous_findings',
      'get_ai_metrics',
      'submit_finding',
    ]);
    expect(String(specialist.messages[0]!.content)).toContain(
      `<solicitacao>\n${PROMPT}\n</solicitacao>`,
    );
    // The second specialist sees the first one's finding (no repetition), not its conversation.
    const perf = calls.find((c) => kind(c) === 'desempenho' && turn(c) === 0)!;
    expect(String(perf.messages[0]!.content)).toContain('- F1 (security): Busca do builder');
    expect(perf.messages).toHaveLength(1);

    // Human decision: approval is recorded and audited, never as an implementation authorization.
    const decided = await admin.http
      .patch(`/api/v1/agent-ops/findings/${f1.id}`, {
        decision: 'APPROVED',
        note: 'Fazer na próxima sprint.',
      })
      .expect(200);
    expect(decided.body).toMatchObject({
      decision: 'APPROVED',
      decisionNote: 'Fazer na próxima sprint.',
      decidedBy: { id: admin.user.id },
    });
    await admin.http
      .patch(`/api/v1/agent-ops/findings/${f2.id}`, { decision: 'LATER' })
      .expect(400);
    expect(
      (await admin.http.get('/api/v1/agent-ops/findings?decision=APPROVED').expect(200)).body.map(
        (f: { ref: string }) => f.ref,
      ),
    ).toEqual(['F1']);

    const audit = await t.prisma.auditEvent.findMany({
      where: { action: { startsWith: 'agent_ops.' } },
      orderBy: { id: 'asc' },
    });
    expect(audit.map((a) => a.action)).toEqual([
      'agent_ops.request_created',
      'agent_ops.request_completed',
      'agent_ops.finding_decided',
    ]);
    expect(audit[2]!.after).toMatchObject({
      decision: 'APPROVED',
      implementationAuthorized: false,
      hasNote: true,
    });
    expect(JSON.stringify(audit.map((a) => a.after))).not.toContain(PROMPT);

    const overview = (await admin.http.get('/api/v1/agent-ops/overview').expect(200)).body;
    expect(overview).toMatchObject({
      requests30d: 1,
      active: 0,
      findingsByDecision: { APPROVED: 1, PENDING: 1 },
      findingsBySeverityPending: { LOW: 1, HIGH: 0 },
    });
    expect((await admin.http.get('/api/v1/agent-ops/agents').expect(200)).body).toHaveLength(6);

    // The tool trace is append-only in the database.
    await expect(t.prisma.agentToolCall.updateMany({ data: { ok: false } })).rejects.toThrow();
  });

  it('refuses a duplicate finding and tells the agent which one it repeats', async () => {
    const admin = await signedIn(t, Role.ADMIN);
    const happy = happyScript();
    script = (p) =>
      kind(p) === 'segurança'
        ? [
            tool('submit_finding', finding()),
            tool(
              'submit_finding',
              finding({ title: 'A busca do builder executa a regex do modelo' }),
            ),
            done('Pronto.'),
          ][turn(p)]!
        : happy(p);
    const { id } = (
      await admin.http.post('/api/v1/agent-ops/requests', { prompt: PROMPT }).expect(202)
    ).body;
    await t.app.get(AgentOpsWorker).runOnce();
    const d = (await admin.http.get(`/api/v1/agent-ops/requests/${id}`).expect(200)).body;
    const sec = d.tasks.find((x: { agentKey: string }) => x.agentKey === 'security');
    expect(sec.toolCalls.map((c: { ok: boolean }) => c.ok)).toEqual([true, false]);
    const dupResult = calls
      .filter((c) => kind(c) === 'segurança' && turn(c) === 2)
      .flatMap((c) => JSON.stringify(c.messages.at(-1)));
    expect(dupResult.join()).toContain('Possível duplicata de F1 (nesta solicitação');
    expect(d.findings.filter((f: { agentKey: string }) => f.agentKey === 'security')).toHaveLength(
      1,
    );
  });

  it('deepens a finding with its specialist, without a planner call ("Investigar mais")', async () => {
    const admin = await signedIn(t, Role.ADMIN);
    const first = (
      await admin.http.post('/api/v1/agent-ops/requests', { prompt: PROMPT }).expect(202)
    ).body;
    await t.app.get(AgentOpsWorker).runOnce();
    const f1 = (await admin.http.get(`/api/v1/agent-ops/requests/${first.id}`).expect(200)).body
      .findings[0];
    calls.length = 0;
    script = (p) =>
      kind(p) === 'segurança'
        ? [
            tool(
              'submit_finding',
              finding({ title: 'Aprofundamento: regex do modelo pode travar o event loop' }),
            ),
            done('Confirmado.'),
          ][turn(p)]!
        : happyScript()(p);

    await admin.http
      .post(`/api/v1/agent-ops/findings/${f1.id}/investigate`, { question: 'Qual o pior caso?' })
      .expect(202);
    // Same governance: one active request at a time.
    await admin.http.post(`/api/v1/agent-ops/findings/${f1.id}/investigate`, {}).expect(409);
    await t.app.get(AgentOpsWorker).runOnce();

    const list = (await admin.http.get('/api/v1/agent-ops/requests').expect(200)).body;
    const followUp = (await admin.http.get(`/api/v1/agent-ops/requests/${list[0].id}`).expect(200))
      .body;
    expect(followUp).toMatchObject({
      status: 'SUCCEEDED',
      planSource: 'DETERMINISTIC',
      parentFinding: { id: f1.id, ref: 'F1', requestId: first.id },
      tasks: [{ agentKey: 'security' }],
      findings: [{ ref: 'F1', title: 'Aprofundamento: regex do modelo pode travar o event loop' }],
    });
    expect(followUp.prompt).toContain('Pergunta do administrador: Qual o pior caso?');
    expect(calls.some((c) => kind(c) === 'plan')).toBe(false);
    const task = calls.find((c) => kind(c) === 'segurança')!;
    expect(String(task.messages[0]!.content)).toContain('<achado_origem>');
    expect(String(task.messages[0]!.content)).toContain(f1.title);
  });

  it('compares with the previous execution: new, found again and not seen again', async () => {
    const admin = await signedIn(t, Role.ADMIN);
    const first = (
      await admin.http.post('/api/v1/agent-ops/requests', { prompt: PROMPT }).expect(202)
    ).body;
    await t.app.get(AgentOpsWorker).runOnce();
    const [f1, f2] = (await admin.http.get(`/api/v1/agent-ops/requests/${first.id}`).expect(200))
      .body.findings;
    await admin.http
      .patch(`/api/v1/agent-ops/findings/${f1.id}`, { decision: 'APPROVED' })
      .expect(200);

    // Second run: security finds F1 again; performance finds nothing.
    const happy = happyScript();
    script = (p) =>
      kind(p) === 'segurança'
        ? [tool('submit_finding', finding()), done('O problema continua.')][turn(p)]!
        : kind(p) === 'desempenho'
          ? done('Nada novo.')
          : happy(p);
    const second = (
      await admin.http.post('/api/v1/agent-ops/requests', { prompt: PROMPT }).expect(202)
    ).body;
    await t.app.get(AgentOpsWorker).runOnce();

    const d = (await admin.http.get(`/api/v1/agent-ops/requests/${second.id}`).expect(200)).body;
    // Finding known problems again is a result, not a failure.
    expect(d.status).toBe('SUCCEEDED');
    expect(d.comparison).toEqual({
      previousRequestId: first.id,
      newCount: 0,
      recurring: [expect.objectContaining({ id: f1.id, ref: 'F1', decision: 'APPROVED' })],
      notSeenAgain: [expect.objectContaining({ id: f2.id, ref: 'F2' })],
    });
    const approved = (
      await admin.http.get('/api/v1/agent-ops/findings?decision=APPROVED').expect(200)
    ).body;
    expect(approved[0]).toMatchObject({ id: f1.id, recurrenceCount: 1 });
    await expect(t.prisma.agentFindingRecurrence.deleteMany()).rejects.toThrow();
  });

  it('writes an implementation proposal only for approved findings, and authorizes it as a separate step', async () => {
    const admin = await signedIn(t, Role.ADMIN);
    const first = (
      await admin.http.post('/api/v1/agent-ops/requests', { prompt: PROMPT }).expect(202)
    ).body;
    await t.app.get(AgentOpsWorker).runOnce();
    const f1 = (await admin.http.get(`/api/v1/agent-ops/requests/${first.id}`).expect(200)).body
      .findings[0];

    const notApproved = await admin.http
      .post(`/api/v1/agent-ops/findings/${f1.id}/propose`)
      .expect(409);
    expect(notApproved.body.type).toBe('/problems/finding-not-approved');
    await admin.http
      .patch(`/api/v1/agent-ops/findings/${f1.id}`, { decision: 'APPROVED' })
      .expect(200);

    calls.length = 0;
    script = (p) =>
      kind(p) === 'planner'
        ? [
            tool('read_file', { path: 'apps/api/src/common/ai/repository-sandbox.ts', endLine: 5 }),
            tool('submit_proposal', {
              summary:
                'Remover a busca por regex que ainda existir e cobrir a busca literal com teste de padrão patológico.',
              files: [
                {
                  path: 'apps/api/src/common/ai/repository-sandbox.ts',
                  change: 'Garantir que só searchText exista.',
                  isNew: false,
                },
                {
                  path: 'apps/api/src/common/ai/redos.spec.ts',
                  change: 'Teste com (a+)+$ em arquivo grande.',
                  isNew: true,
                },
              ],
              steps: ['Revisar usos de RegExp nas ferramentas.', 'Adicionar o teste de regressão.'],
              tests: ['redos.spec.ts: busca literal retorna em menos de 100 ms.'],
              risks: ['Nenhum consumidor externo usa a busca por regex.'],
              rollback: 'Reverter o commit; não há migração nem dados envolvidos.',
              effort: 'S',
            }),
            done('Proposta registrada.'),
          ][turn(p)]!
        : happyScript()(p);
    const proposalReq = (
      await admin.http.post(`/api/v1/agent-ops/findings/${f1.id}/propose`).expect(202)
    ).body;
    expect(proposalReq).toMatchObject({ purpose: 'PROPOSAL', parentFinding: { id: f1.id } });
    await t.app.get(AgentOpsWorker).runOnce();

    const d = (await admin.http.get(`/api/v1/agent-ops/requests/${proposalReq.id}`).expect(200))
      .body;
    expect(d).toMatchObject({
      status: 'SUCCEEDED',
      tasks: [{ agentKey: 'implementation-planner' }],
      findings: [],
      report: null,
      proposal: {
        status: 'PROPOSED',
        finding: { ref: 'F1', decision: 'APPROVED' },
        plan: { effort: 'S', files: [{ isNew: false }, { isNew: true }] },
      },
    });
    // No planner or consolidation call: one task, one proposal.
    expect(calls.map((c) => kind(c))).toEqual(['planner', 'planner', 'planner']);
    const task = calls[0]!;
    expect(task.tools!.map((x) => (x as { name: string }).name)).not.toContain('submit_finding');
    expect(String(task.messages[0]!.content)).toContain('<achado_origem>');

    const again = await admin.http.post(`/api/v1/agent-ops/findings/${f1.id}/propose`).expect(409);
    expect(again.body.type).toBe('/problems/proposal-exists');

    // D9 (Phase 6): another admin authorizes; the approver cannot.
    const other = await signedIn(t, Role.ADMIN);
    const analyst = await signedIn(t, Role.ANALYST);
    await analyst.http
      .patch(`/api/v1/agent-ops/proposals/${d.proposal.id}`, { status: 'AUTHORIZED' })
      .expect(403);
    const authorized = await other.http
      .patch(`/api/v1/agent-ops/proposals/${d.proposal.id}`, {
        status: 'AUTHORIZED',
        note: 'Pode seguir para a fase de execução quando existir.',
      })
      .expect(200);
    expect(authorized.body).toMatchObject({
      status: 'AUTHORIZED',
      decidedBy: { id: other.user.id },
      decisionNote: 'Pode seguir para a fase de execução quando existir.',
    });
    const audit = await t.prisma.auditEvent.findFirstOrThrow({
      where: { action: 'agent_ops.implementation_decided' },
    });
    expect(audit.after).toMatchObject({
      implementationAuthorized: true,
      executionStarted: false,
      mergeAuthorized: false,
      deployAuthorized: false,
    });
    const listed = (
      await admin.http.get('/api/v1/agent-ops/findings?decision=APPROVED').expect(200)
    ).body;
    expect(listed[0].proposal).toMatchObject({ id: d.proposal.id, status: 'AUTHORIZED' });

    // Authorization requires the recommendation to stay approved.
    await other.http
      .patch(`/api/v1/agent-ops/proposals/${d.proposal.id}`, { status: 'PROPOSED' })
      .expect(200);
    await admin.http
      .patch(`/api/v1/agent-ops/findings/${f1.id}`, { decision: 'DEFERRED' })
      .expect(200);
    const stale = await other.http
      .patch(`/api/v1/agent-ops/proposals/${d.proposal.id}`, { status: 'AUTHORIZED' })
      .expect(409);
    expect(stale.body.type).toBe('/problems/finding-not-approved');
  });

  it('fails a proposal request whose planner registers nothing', async () => {
    const admin = await signedIn(t, Role.ADMIN);
    const first = (
      await admin.http.post('/api/v1/agent-ops/requests', { prompt: PROMPT }).expect(202)
    ).body;
    await t.app.get(AgentOpsWorker).runOnce();
    const f1 = (await admin.http.get(`/api/v1/agent-ops/requests/${first.id}`).expect(200)).body
      .findings[0];
    await admin.http
      .patch(`/api/v1/agent-ops/findings/${f1.id}`, { decision: 'APPROVED' })
      .expect(200);
    script = (p) => (kind(p) === 'planner' ? done('Não consegui.') : happyScript()(p));
    const req = (await admin.http.post(`/api/v1/agent-ops/findings/${f1.id}/propose`).expect(202))
      .body;
    await t.app.get(AgentOpsWorker).runOnce();
    const d = (await admin.http.get(`/api/v1/agent-ops/requests/${req.id}`).expect(200)).body;
    expect(d).toMatchObject({ status: 'FAILED', errorCode: 'no-proposal', proposal: null });
  });

  it('is admin-only', async () => {
    const analyst = await signedIn(t, Role.ANALYST, { canDecide: true });
    const operator = await signedIn(t, Role.OPERATOR, { canDecide: true });
    for (const who of [analyst, operator]) {
      for (const path of ['config', 'overview', 'agents', 'tools', 'requests', 'findings'])
        await who.http.get(`/api/v1/agent-ops/${path}`).expect(403);
      await who.http.post('/api/v1/agent-ops/requests', { prompt: PROMPT }).expect(403);
    }
    expect(await t.prisma.agentRequest.count()).toBe(0);
  });

  it('refuses requests carrying personal data, before any model call', async () => {
    const admin = await signedIn(t, Role.ADMIN);
    const cpf = cpfCheckDigits('529982247');
    const res = await admin.http
      .post('/api/v1/agent-ops/requests', {
        prompt: `Investigue por que o cliente ${cpf} teve o crédito negado.`,
      })
      .expect(400);
    expect(res.body.errors[0]).toMatchObject({ field: 'prompt' });
    expect(res.body.errors[0].messages[0]).toMatch(/CPF ou CNPJ/);
    await admin.http.post('/api/v1/agent-ops/requests', { prompt: 'curto' }).expect(400);
    expect(await t.prisma.agentRequest.count()).toBe(0);
  });

  it('allows one active request, cancels a queued one, and enforces the daily budget', async () => {
    const admin = await signedIn(t, Role.ADMIN);
    const first = (
      await admin.http.post('/api/v1/agent-ops/requests', { prompt: PROMPT }).expect(202)
    ).body;
    const busy = await admin.http
      .post('/api/v1/agent-ops/requests', { prompt: PROMPT })
      .expect(409);
    expect(busy.body.type).toBe('/problems/agent-request-in-progress');

    const cancelled = await admin.http
      .post(`/api/v1/agent-ops/requests/${first.id}/cancel`)
      .expect(200);
    expect(cancelled.body).toMatchObject({ status: 'CANCELLED', cancelRequested: true });
    expect(await worker().runOnce()).toBeNull();
    expect(calls).toHaveLength(0);
    await admin.http.post(`/api/v1/agent-ops/requests/${first.id}/cancel`).expect(409);

    // US$ 1.60 already spent today + a new 0.50 ceiling > 2.00 daily budget.
    await t.prisma.agentRequest.create({
      data: {
        prompt: PROMPT,
        requestedById: admin.user.id,
        model: 'claude-haiku-5-5',
        maxCostUsd: new Prisma.Decimal('0.5'),
        maxTasks: 4,
        maxTurnsPerTask: 25,
        timeoutMs: 900_000,
        status: 'SUCCEEDED',
        costUsd: new Prisma.Decimal('1.6'),
        finishedAt: new Date(),
      },
    });
    const over = await admin.http
      .post('/api/v1/agent-ops/requests', { prompt: PROMPT })
      .expect(409);
    expect(over.body.type).toBe('/problems/agent-ops-daily-budget');
    expect((await admin.http.get('/api/v1/agent-ops/config').expect(200)).body.spentTodayUsd).toBe(
      1.6,
    );
  });

  it('falls back to deterministic plan and report when the provider fails', async () => {
    const admin = await signedIn(t, Role.ADMIN);
    const happy = happyScript();
    script = (p) => {
      if (p.output_config?.format) throw new Error('provider down');
      return happy(p);
    };
    const { id } = (
      await admin.http
        .post('/api/v1/agent-ops/requests', {
          prompt: 'Verifique a segurança das ferramentas dos agentes.',
        })
        .expect(202)
    ).body;
    await worker().runOnce();
    const d = (await admin.http.get(`/api/v1/agent-ops/requests/${id}`).expect(200)).body;
    expect(d).toMatchObject({
      status: 'SUCCEEDED',
      planSource: 'DETERMINISTIC',
      report: { source: 'DETERMINISTIC', fallbackReason: 'falha do provedor: UNAVAILABLE' },
    });
    // Keyword "segurança" → only the security specialist.
    expect(d.tasks.map((x: { agentKey: string }) => x.agentKey)).toEqual(['security']);
  });

  it('fails a request whose specialists found nothing', async () => {
    const admin = await signedIn(t, Role.ADMIN);
    const happy = happyScript();
    script = (p) => (p.output_config?.format ? happy(p) : done('Nada relevante encontrado.'));
    const { id } = (
      await admin.http.post('/api/v1/agent-ops/requests', { prompt: PROMPT }).expect(202)
    ).body;
    await worker().runOnce();
    const d = (await admin.http.get(`/api/v1/agent-ops/requests/${id}`).expect(200)).body;
    expect(d).toMatchObject({ status: 'FAILED', errorCode: 'no-findings', report: null });
    expect(calls.filter((c) => kind(c) === 'report')).toHaveLength(0);
  });

  it('stops cooperatively when cancelled mid-run, keeping what was found', async () => {
    const admin = await signedIn(t, Role.ADMIN);
    const happy = happyScript();
    let requestId = '';
    script = async (p) => {
      // The admin cancels while the first specialist is about to finish.
      if (kind(p) === 'segurança' && turn(p) === 2)
        await admin.http.post(`/api/v1/agent-ops/requests/${requestId}/cancel`).expect(200);
      return happy(p);
    };
    requestId = (
      await admin.http.post('/api/v1/agent-ops/requests', { prompt: PROMPT }).expect(202)
    ).body.id;
    await worker().runOnce();
    const d = (await admin.http.get(`/api/v1/agent-ops/requests/${requestId}`).expect(200)).body;
    expect(d.status).toBe('CANCELLED');
    expect(d.tasks.map((x: { status: string }) => x.status)).toEqual(['SUCCEEDED', 'CANCELLED']);
    expect(d.findingCount).toBe(1);
    expect(d.report).toMatchObject({
      source: 'DETERMINISTIC',
      fallbackReason: 'solicitação cancelada',
    });
    // No model call after the cancellation: no performance specialist, no report call.
    expect(calls.some((c) => ['desempenho', 'report'].includes(kind(c)))).toBe(false);
    const actions = (
      await t.prisma.auditEvent.findMany({ where: { action: { startsWith: 'agent_ops.' } } })
    ).map((a) => a.action);
    expect(actions).toEqual(
      expect.arrayContaining(['agent_ops.request_cancel_requested', 'agent_ops.request_cancelled']),
    );
  });

  it('fails a request whose worker stopped renewing the lease (never resumed)', async () => {
    const admin = await signedIn(t, Role.ADMIN);
    const { id } = (
      await admin.http.post('/api/v1/agent-ops/requests', { prompt: PROMPT }).expect(202)
    ).body;
    await t.prisma.agentRequest.update({
      where: { id },
      data: {
        status: 'RUNNING',
        startedAt: new Date(),
        leaseExpiresAt: new Date(Date.now() - 1000),
      },
    });
    expect(await worker().failInterrupted()).toBe(1);
    const d = (await admin.http.get(`/api/v1/agent-ops/requests/${id}`).expect(200)).body;
    expect(d).toMatchObject({ status: 'FAILED', errorCode: 'interrupted' });
    expect(calls).toHaveLength(0);
  });
});

describe('agentic operations without a model client (integration)', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp((b) => b.overrideProvider(AGENT_OPS_CLIENT).useValue(null));
  });
  afterAll(async () => {
    await t?.close();
  });

  it('explains it is unavailable and refuses new requests with 503', async () => {
    await resetDatabase(t.prisma);
    const admin = await signedIn(t, Role.ADMIN);
    expect((await admin.http.get('/api/v1/agent-ops/config').expect(200)).body).toMatchObject({
      available: false,
      reason: 'Defina ANTHROPIC_API_KEY no ambiente da API.',
    });
    const res = await admin.http.post('/api/v1/agent-ops/requests', { prompt: PROMPT }).expect(503);
    expect(res.body.type).toBe('/problems/agent-ops-unavailable');
    expect(await t.app.get(AgentOpsWorker).runOnce()).toBeNull();
  });
});

describe('agentic operations runtime (integration)', () => {
  let t: TestApp;
  let script: (p: Params) => Reply | Promise<Reply>;
  const calls: Params[] = [];
  beforeAll(async () => {
    t = await createTestApp((b) =>
      b.overrideProvider(AGENT_OPS_CLIENT).useValue({
        messages: {
          create: async (p: Params) => {
            calls.push(structuredClone(p));
            return script(p);
          },
        },
      }),
    );
  });
  beforeEach(async () => {
    await resetDatabase(t.prisma);
    calls.length = 0;
    script = happyScript();
  });
  afterAll(async () => {
    await t?.close();
  });

  it('keeps the database "single active request" index in sync with the shared status list', async () => {
    const [idx] = await t.prisma.$queryRaw<{ indexdef: string }[]>`
      SELECT indexdef FROM pg_indexes WHERE indexname = 'agent_requests_single_active'`;
    const listed = [...idx!.indexdef.matchAll(/'([A-Z_]+)'/g)].map((m) => m[1]).sort();
    expect(listed).toEqual([...ACTIVE_AGENT_REQUEST_STATUSES].sort());
  });

  it('never runs the same request twice when two worker instances poll at once', async () => {
    const admin = await signedIn(t, Role.ADMIN);
    await admin.http.post('/api/v1/agent-ops/requests', { prompt: PROMPT }).expect(202);
    // A second Nest instance without HTTP, like src/worker.ts, on the same database.
    const other = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(AGENT_OPS_CLIENT)
      .useValue({ messages: { create: async (p: Params) => (calls.push(p), script(p)) } })
      .compile();
    await other.init();
    try {
      const workers = [t.app.get(AgentOpsWorker), other.get(AgentOpsWorker)];
      const claimed = await Promise.all([...workers, ...workers].map((w) => w.runOnce()));
      expect(claimed.filter(Boolean)).toHaveLength(1);
      expect(calls.filter((c) => kind(c) === 'plan')).toHaveLength(1);
    } finally {
      await other.close();
    }
  });

  // Last: shutting the worker down makes it refuse further work in this app.
  it('on shutdown, stops before the next model call and ends FAILED/shutdown keeping findings', async () => {
    const admin = await signedIn(t, Role.ADMIN);
    const worker = t.app.get(AgentOpsWorker);
    const happy = happyScript();
    let destroying: Promise<void> | null = null;
    script = (p) => {
      // SIGTERM arrives while the first specialist finishes its finding.
      if (kind(p) === 'segurança' && turn(p) === 2 && !destroying)
        destroying = worker.onModuleDestroy();
      return happy(p);
    };
    const { id } = (
      await admin.http.post('/api/v1/agent-ops/requests', { prompt: PROMPT }).expect(202)
    ).body;
    await worker.runOnce();
    await destroying;
    const d = (await admin.http.get(`/api/v1/agent-ops/requests/${id}`).expect(200)).body;
    expect(d).toMatchObject({
      status: 'FAILED',
      errorCode: 'shutdown',
      findingCount: 1,
      report: { source: 'DETERMINISTIC', fallbackReason: 'API em desligamento' },
    });
    expect(calls.some((c) => ['desempenho', 'report'].includes(kind(c)))).toBe(false);
    expect(await worker.runOnce()).toBeNull();
  });
});

describe('agentic operations data tools (integration)', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp((b) => b.overrideProvider(AGENT_OPS_CLIENT).useValue(null));
  });
  afterAll(async () => {
    await t?.close();
  });

  it('returns aggregates only: no customer data, document content, comments or notes', async () => {
    await resetDatabase(t.prisma);
    const admin = await signedIn(t, Role.ADMIN);
    const cpf = cpfCheckDigits('529982247');
    const SECRETS = [
      'Maria Sigilosa',
      cpf,
      'maria.sigilosa@exemplo.test',
      'Rua Secreta',
      'holerite-maria.pdf',
      'comentario-sigiloso',
      'nota-sigilosa',
      'descricao-sigilosa',
      'detalhe-sigiloso',
    ];
    const customer = await t.prisma.customer.create({
      data: {
        type: 'INDIVIDUAL',
        name: 'Maria Sigilosa',
        documentNumber: cpf,
        email: 'maria.sigilosa@exemplo.test',
        phone: '+55 11 90000-0001',
        birthOrFoundationDate: new Date('1985-03-10'),
        addressStreet: 'Rua Secreta',
        addressNumber: '1',
        addressDistrict: 'Centro',
        addressCity: 'Cidade Demo',
        addressState: 'SP',
        addressZipCode: '01000000',
        status: 'ACTIVE',
        createdById: admin.user.id,
      },
    });
    const app = await t.prisma.creditApplication.create({
      data: {
        customerId: customer.id,
        productType: 'PERSONAL_LOAN',
        requestedAmount: new Prisma.Decimal('10000.00'),
        termMonths: 24,
        purpose: 'Reforma',
        declaredMonthlyIncome: new Prisma.Decimal('5000.00'),
        createdById: admin.user.id,
      },
    });
    const doc = await t.prisma.creditDocument.create({
      data: {
        applicationId: app.id,
        type: 'PROOF_OF_INCOME',
        originalName: 'holerite-maria.pdf',
        storageKey: 'documents/x',
        mimeType: 'application/pdf',
        sizeBytes: 10,
        sha256: 'a'.repeat(64),
        uploadedById: admin.user.id,
      },
    });
    const run = await t.prisma.aiAnalysisRun.create({
      data: {
        applicationId: app.id,
        trigger: 'MANUAL',
        status: 'SUCCEEDED',
        inputFingerprint: 'b'.repeat(64),
        applicationVersion: 1,
        model: 'claude-haiku-5-5',
        pipelineVersion: 'p',
        extractionSchemaVersion: 's',
        promptVersion: 'v',
        costUsd: new Prisma.Decimal('0.01'),
        finishedAt: new Date(),
        reportSnapshot: { findings: [{ subject: 'NAME', value: 'Maria Sigilosa', cpf }] },
      },
    });
    await t.prisma.aiDocumentExtraction.create({
      data: {
        runId: run.id,
        documentId: doc.id,
        documentSha256: 'a'.repeat(64),
        declaredType: 'PROOF_OF_INCOME',
        status: 'OK',
        hasTextLayer: true,
        injectionAlert: false,
        injectionPatterns: [],
        fields: [{ key: 'name', value: 'Maria Sigilosa', quote: `Maria Sigilosa ${cpf}` }],
        schemaErrors: [],
      },
    });
    await t.prisma.aiFindingFeedback.create({
      data: {
        runId: run.id,
        findingId: 'NAME:x',
        authorId: admin.user.id,
        verdict: 'INCORRECT',
        comment: 'comentario-sigiloso',
      },
    });
    const req = await t.prisma.agentRequest.create({
      data: {
        prompt: PROMPT,
        requestedById: admin.user.id,
        model: 'claude-haiku-5-5',
        maxCostUsd: new Prisma.Decimal('0.5'),
        maxTasks: 4,
        maxTurnsPerTask: 25,
        timeoutMs: 900_000,
        status: 'SUCCEEDED',
        finishedAt: new Date(),
      },
    });
    const task = await t.prisma.agentTask.create({
      data: {
        requestId: req.id,
        seq: 1,
        agentKey: 'security',
        agentVersion: 'security-v3',
        objective: 'x'.repeat(30),
        status: 'SUCCEEDED',
        stopReason: 'done',
        turns: 4,
        finishedAt: new Date(),
      },
    });
    await t.prisma.agentFinding.create({
      data: {
        requestId: req.id,
        taskId: task.id,
        ref: 'F1',
        agentKey: 'security',
        title: 'Rota sem paginação',
        category: 'PERFORMANCE',
        severity: 'LOW',
        area: 'Clientes',
        description: 'descricao-sigilosa',
        evidence: 'e',
        recommendation: 'r',
        files: ['README.md'],
        decision: 'REJECTED',
        decisionNote: 'nota-sigilosa',
        decidedById: admin.user.id,
        decidedAt: new Date(),
      },
    });
    const dir = await mkdtemp(join(tmpdir(), 'role-reports-'));
    await writeFile(
      join(dir, '2026-11-28T10-00-00-000Z.json'),
      JSON.stringify({
        model: 'claude-haiku-5-5',
        agentCostUsd: 0.03,
        productCostUsd: 0.01,
        scenarios: [
          {
            id: 'aprovacao',
            title: 'Fluxo completo',
            phases: [{ result: { finalText: 'Maria Sigilosa aprovada' } }],
            checks: [{ name: 'solicitação aprovada', ok: true, detail: 'detalhe-sigiloso' }],
          },
        ],
        permissions: [{ name: 'admin não decide crédito', ok: true, detail: 'detalhe-sigiloso' }],
      }),
    );

    const data = t.app.get(AgentDataService);
    const outputs = {
      aiMetrics: await data.aiMetrics(30),
      stats: await data.agentOpsStats(30),
      previous: await data.previousFindings({}),
      report: await data.latestRoleAgentReport(dir),
    };
    // Useful aggregates are there…
    expect(outputs.aiMetrics.feedback).toMatchObject({ total: 1, incorrect: 1 });
    expect(outputs.stats.agents[0]).toMatchObject({ agentKey: 'security', tasks: 1, findings: 1 });
    expect(outputs.previous[0]).toMatchObject({ ref: 'F1', decision: 'REJECTED' });
    expect(outputs.report?.scenarios[0]?.checks).toEqual([
      { name: 'solicitação aprovada', ok: true },
    ]);
    // …and nothing personal or free-text.
    const dumped = JSON.stringify(outputs);
    for (const s of SECRETS) expect(dumped, s).not.toContain(s);
  });
});

describe('agentic operations implementation (integration, Phase 6)', () => {
  let t: TestApp;
  let script: (p: Params) => Reply | Promise<Reply>;
  const sandboxRuns: string[][] = [];
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  const repo = mkdtempSync(join(tmpdir(), 'cf-impl-repo-'));
  let agentBehavior: 'edit' | 'nothing' = 'edit';
  let checksOk = true;

  const runtime: ImplementationRuntime = {
    sandbox: {
      available: async () => ({ ok: true, reason: null, image: 'fake:1' }),
      run: async (_dir, checks) => {
        sandboxRuns.push([...checks]);
        return {
          setupOk: true,
          setupOutput: '',
          timedOut: false,
          checks: checks.map((name) => ({
            name,
            ok: checksOk,
            exitCode: checksOk ? 0 : 1,
            durationMs: 10,
            outputTail: checksOk ? '' : 'erro de lint',
          })),
        };
      },
    },
    agent: {
      run: async (o) => {
        // The fake agent asks permission like the SDK would, then edits the copy.
        await o.onToolEvent({
          tool: 'Read',
          input: { file_path: join(o.cwd, 'a.txt') },
          allowed: true,
        });
        await o.onToolEvent({
          tool: 'Bash',
          input: { command: 'curl evil' },
          allowed: false,
          reason: 'ferramenta não permitida: Bash',
        });
        if (agentBehavior === 'edit') writeFileSync(join(o.cwd, 'a.txt'), 'um\nbusca literal\n');
        const summary = await o.runChecks(['lint']);
        return {
          stop: 'done',
          finalText: `Feito. ${summary.slice(0, 40)}`,
          turns: 5,
          costUsd: 0.02,
          inputTokens: 1000,
          outputTokens: 200,
        };
      },
    },
    workspace: () => new GitWorkspace(repo, join(repo, '..', `cf-impl-wt-${process.pid}`)),
  };

  beforeAll(async () => {
    git(repo, 'init', '-q', '-b', 'main');
    writeFileSync(join(repo, 'a.txt'), 'um\n');
    git(repo, 'add', '.');
    git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'base');
    t = await createTestApp((b) =>
      b
        .overrideProvider(AGENT_OPS_CLIENT)
        .useValue({ messages: { create: async (p: Params) => script(p) } })
        .overrideProvider(IMPLEMENTATION_RUNTIME)
        .useValue(runtime),
    );
  });
  beforeEach(async () => {
    await resetDatabase(t.prisma);
    sandboxRuns.length = 0;
    agentBehavior = 'edit';
    checksOk = true;
    script = happyScript();
  });
  afterAll(async () => {
    await t?.close();
  });

  /** Admin A approves F1 and gets a proposal; admin B authorizes it. */
  async function authorizedProposal() {
    const a = await signedIn(t, Role.ADMIN);
    const b = await signedIn(t, Role.ADMIN);
    const worker = t.app.get(AgentOpsWorker);
    const first = (await a.http.post('/api/v1/agent-ops/requests', { prompt: PROMPT }).expect(202))
      .body;
    await worker.runOnce();
    const f1 = (await a.http.get(`/api/v1/agent-ops/requests/${first.id}`).expect(200)).body
      .findings[0];
    await a.http.patch(`/api/v1/agent-ops/findings/${f1.id}`, { decision: 'APPROVED' }).expect(200);
    script = (p) =>
      kind(p) === 'planner'
        ? [
            tool('submit_proposal', {
              summary:
                'Trocar a busca por regex do modelo por busca literal e cobrir com teste de regressão.',
              files: [
                {
                  path: 'apps/api/src/common/ai/repository-sandbox.ts',
                  change: 'Só searchText.',
                  isNew: false,
                },
              ],
              steps: [
                'Remover a busca por regex restante.',
                'Adicionar teste de padrão patológico.',
              ],
              tests: ['Teste de regressão com (a+)+$.'],
              risks: ['Nenhum consumidor externo.'],
              rollback: 'Reverter o commit; sem migração de dados.',
              effort: 'S',
            }),
            done('ok'),
          ][turn(p)]!
        : happyScript()(p);
    const pr = (await a.http.post(`/api/v1/agent-ops/findings/${f1.id}/propose`).expect(202)).body;
    await worker.runOnce();
    const proposal = (await a.http.get(`/api/v1/agent-ops/requests/${pr.id}`).expect(200)).body
      .proposal;
    return { a, b, proposal, worker };
  }

  it('requires another person to authorize and start, then commits to a local branch only', async () => {
    const { a, b, proposal, worker } = await authorizedProposal();

    // D9: the approver can neither authorize nor start.
    const self = await a.http
      .patch(`/api/v1/agent-ops/proposals/${proposal.id}`, { status: 'AUTHORIZED' })
      .expect(403);
    expect(self.body.type).toBe('/problems/segregation-required');
    await a.http.post(`/api/v1/agent-ops/proposals/${proposal.id}/implement`).expect(409); // not authorized yet
    await b.http
      .patch(`/api/v1/agent-ops/proposals/${proposal.id}`, { status: 'AUTHORIZED' })
      .expect(200);
    const selfStart = await a.http
      .post(`/api/v1/agent-ops/proposals/${proposal.id}/implement`)
      .expect(403);
    expect(selfStart.body.type).toBe('/problems/segregation-required');
    const analyst = await signedIn(t, Role.ANALYST);
    await analyst.http.post(`/api/v1/agent-ops/proposals/${proposal.id}/implement`).expect(403);

    const started = (
      await b.http.post(`/api/v1/agent-ops/proposals/${proposal.id}/implement`).expect(202)
    ).body;
    expect(started.purpose).toBe('IMPLEMENTATION');
    await b.http.post(`/api/v1/agent-ops/proposals/${proposal.id}/implement`).expect(409);
    await worker.runOnce();

    const d = (await b.http.get(`/api/v1/agent-ops/requests/${started.id}`).expect(200)).body;
    expect(d).toMatchObject({
      status: 'SUCCEEDED',
      tasks: [{ agentKey: 'implementer', status: 'SUCCEEDED' }],
      implementation: { status: 'SUCCEEDED', filesChanged: 1, insertions: 1 },
    });
    // Agent's own check + final verification by code (all checks).
    expect(sandboxRuns).toEqual([['lint'], ['typecheck', 'lint', 'unit-tests', 'format']]);
    expect(d.implementation.checks.every((c: { ok: boolean }) => c.ok)).toBe(true);
    expect(d.implementation.patch).toContain('+busca literal');
    // Denied attempts are traced.
    expect(d.tasks[0].toolCalls.map((c: { tool: string; ok: boolean }) => [c.tool, c.ok])).toEqual([
      ['Read', true],
      ['Bash', false],
    ]);
    // Local branch with the commit; checkout untouched; no remote.
    const branch = d.implementation.branch as string;
    expect(git(repo, 'log', '-1', '--format=%H', branch)).toBe(d.implementation.commitSha);
    expect(git(repo, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('main');
    expect(git(repo, 'remote')).toBe('');
    expect(git(repo, 'worktree', 'list').split('\n')).toHaveLength(1);

    const audit = await t.prisma.auditEvent.findMany({
      where: {
        action: { in: ['agent_ops.implementation_started', 'agent_ops.implementation_finished'] },
      },
      orderBy: { id: 'asc' },
    });
    expect(audit.map((x) => x.action)).toEqual([
      'agent_ops.implementation_started',
      'agent_ops.implementation_finished',
    ]);
    expect(audit[1]!.after).toMatchObject({
      status: 'SUCCEEDED',
      branch,
      pushed: false,
      merged: false,
      deployed: false,
    });
    const shown = (await b.http.get(`/api/v1/agent-ops/requests/${proposal.requestId}`).expect(200))
      .body.proposal;
    expect(shown.latestRun).toMatchObject({ status: 'SUCCEEDED', branch });
  });

  it('keeps a branch with failing checks for inspection, and discards attempts without changes', async () => {
    const { b, proposal, worker } = await authorizedProposal();
    await b.http
      .patch(`/api/v1/agent-ops/proposals/${proposal.id}`, { status: 'AUTHORIZED' })
      .expect(200);

    checksOk = false;
    const r1 = (
      await b.http.post(`/api/v1/agent-ops/proposals/${proposal.id}/implement`).expect(202)
    ).body;
    await worker.runOnce();
    const d1 = (await b.http.get(`/api/v1/agent-ops/requests/${r1.id}`).expect(200)).body;
    expect(d1).toMatchObject({ status: 'PARTIAL', implementation: { status: 'CHECKS_FAILED' } });
    expect(git(repo, 'branch', '--list', d1.implementation.branch)).toContain('agent/impl-');

    checksOk = true;
    agentBehavior = 'nothing';
    const r2 = (
      await b.http.post(`/api/v1/agent-ops/proposals/${proposal.id}/implement`).expect(202)
    ).body;
    await worker.runOnce();
    const d2 = (await b.http.get(`/api/v1/agent-ops/requests/${r2.id}`).expect(200)).body;
    expect(d2).toMatchObject({
      status: 'PARTIAL',
      implementation: { status: 'NO_CHANGES', branch: null },
    });
  });
});
