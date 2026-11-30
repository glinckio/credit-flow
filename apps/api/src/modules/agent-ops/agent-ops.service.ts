import {
  ACTIVE_AGENT_REQUEST_STATUSES,
  AGENT_REQUEST_TEXT_MESSAGES,
  type AgentFindingSeverity,
  type AgentFindingView,
  type AgentOpsConfigView,
  type AgentOpsOverview,
  type AgentReport,
  type AgentRequestDetail,
  type AgentImplementationRunView,
  type AgentProposalView,
  type ImplementationAvailabilityView,
  type AgentRequestPurpose,
  type AgentRequestSummary,
  type ImplementationPlan,
  type ImplementationProposalStatus,
  type AgentRunComparison,
  type RecommendationDecision,
  SEVERITY_ORDER,
  isActiveAgentRequest,
  screenAgentRequestText,
} from '@creditflow/shared';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { AppException, Problems } from '../../common/http/app-exception.js';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import type { AuthUser } from '../auth/auth-user.js';
import { agentByKey } from './agent-registry.js';
import { AgentOpsSettings, IMPLEMENTATION_RUNTIME } from './agent-ops.settings.js';
import type { ImplementationRuntime } from './implementation/executor.js';

const ACTIVE = [...ACTIVE_AGENT_REQUEST_STATUSES];
const startOfUtcDay = (d = new Date()) =>
  new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
const usd = (v: { toFixed(n: number): string } | null | undefined) => (v ?? 0).toFixed(6);
const iso = (d: Date | null) => d?.toISOString() ?? null;

const summarySelect = {
  id: true,
  prompt: true,
  status: true,
  model: true,
  maxCostUsd: true,
  costUsd: true,
  inputTokens: true,
  outputTokens: true,
  errorCode: true,
  cancelRequestedAt: true,
  queuedAt: true,
  startedAt: true,
  finishedAt: true,
  requestedBy: { select: { id: true, name: true } },
  _count: { select: { tasks: true, findings: true } },
  parentFinding: { select: { id: true, requestId: true, ref: true, title: true } },
  purpose: true,
} satisfies Prisma.AgentRequestSelect;
type SummaryRow = Prisma.AgentRequestGetPayload<{ select: typeof summarySelect }>;

const findingInclude = {
  decidedBy: { select: { id: true, name: true } },
  _count: { select: { recurrences: true } },
  proposals: {
    orderBy: { createdAt: 'desc' },
    take: 1,
    select: { id: true, requestId: true, status: true },
  },
} satisfies Prisma.AgentFindingInclude;
type FindingRow = Prisma.AgentFindingGetPayload<{ include: typeof findingInclude }>;

const proposalInclude = {
  decidedBy: { select: { id: true, name: true } },
  finding: { select: { ref: true, title: true, requestId: true, decision: true } },
  runs: {
    orderBy: { createdAt: 'desc' },
    take: 1,
    select: { id: true, requestId: true, status: true, branch: true },
  },
} satisfies Prisma.AgentImplementationProposalInclude;
type ProposalRow = Prisma.AgentImplementationProposalGetPayload<{
  include: typeof proposalInclude;
}>;

/**
 * Agentic Operations (ADR-0013) — governance layer used by the HTTP API.
 * Only enqueues work (the worker runs it), enforces the request screening,
 * the per-request and daily cost ceilings and "one active request at a time",
 * exposes history and traces, and records human decisions on findings.
 */
@Injectable()
export class AgentOpsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly settings: AgentOpsSettings,
    @Inject(IMPLEMENTATION_RUNTIME) private readonly implementation: ImplementationRuntime | null,
  ) {}

  async spentTodayUsd(): Promise<number> {
    const [spent, active] = await Promise.all([
      this.prisma.agentRequest.aggregate({
        _sum: { costUsd: true },
        where: { queuedAt: { gte: startOfUtcDay() } },
      }),
      this.prisma.agentRequest.findMany({
        where: { status: { in: ACTIVE } },
        select: { maxCostUsd: true, costUsd: true },
      }),
    ]);
    // Active requests count at their ceiling: they may still spend up to it.
    const reserved = active.reduce((s, r) => s + Number(r.maxCostUsd) - Number(r.costUsd), 0);
    return Number(spent._sum.costUsd ?? 0) + reserved;
  }

  async configView(): Promise<AgentOpsConfigView> {
    const { available, reason } = this.settings.view();
    const l = this.settings.limits();
    return {
      available,
      reason,
      model: l.model,
      maxCostUsd: l.maxCostUsd,
      dailyBudgetUsd: l.dailyBudgetUsd,
      spentTodayUsd: Math.round((await this.spentTodayUsd()) * 1e6) / 1e6,
      maxTasks: l.maxTasks,
      maxTurnsPerTask: l.maxTurnsPerTask,
      timeoutMs: l.timeoutMs,
    };
  }

  create(actor: AuthUser, rawPrompt: string): Promise<AgentRequestDetail> {
    return this.enqueue(actor, rawPrompt, null, 'ANALYSIS');
  }

  /**
   * "Investigar mais" (Phase 4): a new request that deepens one finding with
   * the specialist that recorded it. Same governance as any request (screened
   * text, ceilings, one active at a time); the admin may add a question.
   */
  async investigate(
    actor: AuthUser,
    findingId: string,
    question?: string,
  ): Promise<AgentRequestDetail> {
    const finding = await this.prisma.agentFinding.findUnique({ where: { id: findingId } });
    if (!finding) throw Problems.notFound('Recomendação');
    const q = question?.trim();
    const text = [
      `Investigar mais o achado ${finding.ref} ("${finding.title}").`,
      q ? `Pergunta do administrador: ${q}` : '',
    ]
      .filter(Boolean)
      .join('\n');
    return this.enqueue(actor, text, finding.id, 'FOLLOW_UP');
  }

  private async enqueue(
    actor: AuthUser,
    rawPrompt: string,
    parentFindingId: string | null,
    purpose: AgentRequestPurpose,
    afterCreate?: (tx: Prisma.TransactionClient, requestId: string) => Promise<void>,
  ): Promise<AgentRequestDetail> {
    const { available, reason } = this.settings.view();
    if (!available)
      throw new AppException(
        HttpStatus.SERVICE_UNAVAILABLE,
        'agent-ops-unavailable',
        'Agentic Operations indisponível',
        reason ?? undefined,
      );
    const screened = screenAgentRequestText(rawPrompt);
    if (!screened.ok)
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        'validation-error',
        'Solicitação inválida',
        'Corrija o texto da solicitação.',
        [
          {
            field: 'prompt',
            messages: screened.problems.map((p) => AGENT_REQUEST_TEXT_MESSAGES[p]),
          },
        ],
      );
    const l = this.settings.limits();
    if ((await this.spentTodayUsd()) + l.maxCostUsd > l.dailyBudgetUsd + 1e-9)
      throw Problems.conflict(
        'agent-ops-daily-budget',
        'Orçamento diário de Agentic Operations atingido',
        `O teto diário é US$ ${l.dailyBudgetUsd.toFixed(2)}. Tente novamente amanhã (UTC) ou ajuste AGENT_OPS_DAILY_BUDGET_USD.`,
      );

    let id: string;
    try {
      id = await this.prisma.$transaction(async (tx) => {
        const req = await tx.agentRequest.create({
          data: {
            prompt: screened.text,
            requestedById: actor.id,
            parentFindingId,
            purpose,
            model: l.model,
            maxCostUsd: new Prisma.Decimal(l.maxCostUsd.toFixed(6)),
            maxTasks: l.maxTasks,
            maxTurnsPerTask: l.maxTurnsPerTask,
            timeoutMs: l.timeoutMs,
          },
        });
        await this.audit.record(tx, {
          actorId: actor.id,
          action: 'agent_ops.request_created',
          entityType: 'AgentRequest',
          entityId: req.id,
          // The text itself stays in the request row; the audit keeps metadata only.
          after: {
            model: l.model,
            maxCostUsd: l.maxCostUsd,
            maxTasks: l.maxTasks,
            promptChars: screened.text.length,
            parentFindingId,
            purpose,
          },
        });
        await afterCreate?.(tx, req.id);
        return req.id;
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002')
        throw Problems.conflict(
          'agent-request-in-progress',
          'Já existe uma solicitação de Agentic Operations em andamento',
          'Aguarde o término ou cancele a solicitação atual.',
        );
      throw err;
    }
    return this.get(id);
  }

  async cancel(actor: AuthUser, id: string): Promise<AgentRequestDetail> {
    const req = await this.prisma.agentRequest.findUnique({ where: { id } });
    if (!req) throw Problems.notFound('Solicitação');
    if (!isActiveAgentRequest(req.status))
      throw Problems.conflict('agent-request-finished', 'A solicitação já terminou');
    await this.prisma.$transaction(async (tx) => {
      if (req.status === 'QUEUED') {
        // Not claimed yet: cancelled right away (the claim skips cancel-requested rows).
        await tx.agentRequest.updateMany({
          where: { id, status: 'QUEUED' },
          data: {
            status: 'CANCELLED',
            cancelRequestedAt: new Date(),
            cancelRequestedById: actor.id,
            finishedAt: new Date(),
          },
        });
      } else {
        await tx.agentRequest.updateMany({
          where: { id, cancelRequestedAt: null },
          data: { cancelRequestedAt: new Date(), cancelRequestedById: actor.id },
        });
      }
      await this.audit.record(tx, {
        actorId: actor.id,
        action: 'agent_ops.request_cancel_requested',
        entityType: 'AgentRequest',
        entityId: id,
        before: { status: req.status },
      });
    });
    return this.get(id);
  }

  async list(): Promise<AgentRequestSummary[]> {
    const rows = await this.prisma.agentRequest.findMany({
      orderBy: { queuedAt: 'desc' },
      take: 50,
      select: summarySelect,
    });
    return rows.map(toSummary);
  }

  async get(id: string): Promise<AgentRequestDetail> {
    const row = await this.prisma.agentRequest.findUnique({
      where: { id },
      select: {
        ...summarySelect,
        planSource: true,
        planSummary: true,
        report: true,
        tasks: {
          orderBy: { seq: 'asc' },
          include: { toolCalls: { orderBy: { seq: 'asc' } } },
        },
        findings: { include: findingInclude },
        proposal: { include: proposalInclude },
        implementation: true,
      },
    });
    if (!row) throw Problems.notFound('Solicitação');
    const comparison = isActiveAgentRequest(row.status) ? null : await this.compare(row);
    return {
      ...toSummary(row),
      planSource: (row.planSource as AgentRequestDetail['planSource']) ?? null,
      planSummary: row.planSummary,
      report: (row.report as unknown as AgentReport | null) ?? null,
      tasks: row.tasks.map((t) => ({
        id: t.id,
        seq: t.seq,
        agentKey: t.agentKey,
        agentName: agentByKey(t.agentKey)?.name ?? t.agentKey,
        agentVersion: t.agentVersion,
        objective: t.objective,
        status: t.status,
        stopReason: t.stopReason,
        errorCode: t.errorCode,
        summary: t.summary,
        turns: t.turns,
        inputTokens: t.inputTokens,
        outputTokens: t.outputTokens,
        costUsd: usd(t.costUsd),
        startedAt: iso(t.startedAt),
        finishedAt: iso(t.finishedAt),
        toolCalls: t.toolCalls.map((c) => ({
          seq: c.seq,
          tool: c.tool,
          input: c.input,
          ok: c.ok,
          outputChars: c.outputChars,
          durationMs: c.durationMs,
        })),
      })),
      findings: sortFindings(row.findings.map(toFinding)),
      comparison,
      proposal: row.proposal ? toProposal(row.proposal) : null,
      implementation: row.implementation ? toRun(row.implementation) : null,
    };
  }

  /**
   * Comparison with earlier executions (Phase 4). New = recorded here (the
   * duplicate check guarantees they are new); recurring = earlier findings an
   * agent found again here; not seen again = findings of the previous regular
   * request, by agents that also ran here, neither recorded nor found again.
   */
  private async compare(row: {
    id: string;
    queuedAt: Date;
    tasks: Array<{ agentKey: string; status: string }>;
    findings: unknown[];
  }): Promise<AgentRunComparison> {
    const earlierRef = {
      id: true,
      requestId: true,
      ref: true,
      title: true,
      severity: true,
      decision: true,
    } as const;
    const [recurrences, previous] = await Promise.all([
      this.prisma.agentFindingRecurrence.findMany({
        where: { requestId: row.id },
        orderBy: { id: 'asc' },
        select: { finding: { select: earlierRef } },
      }),
      this.prisma.agentRequest.findFirst({
        where: {
          id: { not: row.id },
          parentFindingId: null,
          queuedAt: { lt: row.queuedAt },
          status: { in: ['SUCCEEDED', 'PARTIAL', 'CANCELLED'] },
          findings: { some: {} },
        },
        orderBy: { queuedAt: 'desc' },
        select: { id: true, findings: { select: { ...earlierRef, agentKey: true } } },
      }),
    ]);
    const recurring = recurrences.map((r) => r.finding);
    const seen = new Set(recurring.map((f) => f.id));
    const ranHere = new Set(
      row.tasks.filter((t) => t.status === 'SUCCEEDED').map((t) => t.agentKey),
    );
    const notSeenAgain = (previous?.findings ?? [])
      .filter((f) => ranHere.has(f.agentKey) && !seen.has(f.id))
      .map(({ agentKey: _a, ...f }) => f);
    return {
      previousRequestId: previous?.id ?? null,
      newCount: row.findings.length,
      recurring,
      notSeenAgain,
    };
  }

  async listFindings(filter: {
    decision?: RecommendationDecision;
    severity?: AgentFindingSeverity;
  }): Promise<AgentFindingView[]> {
    const rows = await this.prisma.agentFinding.findMany({
      where: { decision: filter.decision, severity: filter.severity },
      // Enum order in PostgreSQL follows the declaration (CRITICAL → LOW), sorted before the limit.
      orderBy: [{ severity: 'asc' }, { createdAt: 'desc' }],
      take: 200,
      include: findingInclude,
    });
    return rows.map(toFinding);
  }

  /**
   * Phase 5: asks the implementation planner for a proposal for an APPROVED
   * finding. Text only; one open proposal per finding (a declined one may be
   * regenerated). Same governance as any request.
   */
  async propose(actor: AuthUser, findingId: string): Promise<AgentRequestDetail> {
    const finding = await this.prisma.agentFinding.findUnique({
      where: { id: findingId },
      include: { proposals: { where: { status: { in: ['PROPOSED', 'AUTHORIZED'] } }, take: 1 } },
    });
    if (!finding) throw Problems.notFound('Recomendação');
    if (finding.decision !== 'APPROVED')
      throw Problems.conflict(
        'finding-not-approved',
        'Só recomendações aprovadas recebem proposta de implementação',
      );
    if (finding.proposals.length)
      throw Problems.conflict(
        'proposal-exists',
        'Esta recomendação já tem uma proposta aguardando decisão ou autorizada',
      );
    return this.enqueue(
      actor,
      `Proposta de implementação para a recomendação aprovada ${finding.ref} ("${finding.title}").`,
      finding.id,
      'PROPOSAL',
    );
  }

  /**
   * "Autorizar implementação" (Phase 5): a human step separate from approving
   * the recommendation. Executes nothing — there is no executor yet (Phase 6) —
   * and never authorizes merge or deploy.
   */
  /** Phase 6: whether implementations can run here (API key, Docker, sandbox image). */
  async implementationAvailability(): Promise<ImplementationAvailabilityView> {
    const base = this.settings.view();
    if (!base.available) return { available: false, reason: base.reason, sandboxImage: '' };
    if (!this.implementation)
      return {
        available: false,
        reason: 'Defina ANTHROPIC_API_KEY no ambiente da API.',
        sandboxImage: '',
      };
    const s = await this.implementation.sandbox.available();
    return { available: s.ok, reason: s.reason, sandboxImage: s.image };
  }

  /**
   * Phase 6 (D3 Docker, D4 Agent SDK, D6 local branch, D9 segregation): runs
   * an AUTHORIZED proposal. The agent edits an isolated copy, checks run in a
   * network-less sandbox, the result is a LOCAL branch. Never pushes, merges
   * or deploys. Whoever approved the recommendation cannot start it.
   */
  async implement(actor: AuthUser, proposalId: string): Promise<AgentRequestDetail> {
    const proposal = await this.prisma.agentImplementationProposal.findUnique({
      where: { id: proposalId },
      include: { finding: true },
    });
    if (!proposal) throw Problems.notFound('Proposta');
    if (proposal.status !== 'AUTHORIZED')
      throw Problems.conflict(
        'proposal-not-authorized',
        'A implementação desta proposta não foi autorizada',
      );
    if (proposal.finding.decision !== 'APPROVED')
      throw Problems.conflict('finding-not-approved', 'A recomendação não está mais aprovada');
    if (proposal.finding.decidedById === actor.id) throw segregation('iniciar a implementação');
    const availability = await this.implementationAvailability();
    if (!availability.available)
      throw new AppException(
        HttpStatus.SERVICE_UNAVAILABLE,
        'implementation-unavailable',
        'Implementação indisponível',
        availability.reason ?? undefined,
      );
    try {
      return await this.enqueue(
        actor,
        `Implementar a proposta autorizada da recomendação ${proposal.finding.ref} ("${proposal.finding.title}") num branch local.`,
        proposal.findingId,
        'IMPLEMENTATION',
        async (tx, requestId) => {
          await tx.agentImplementationRun.create({ data: { requestId, proposalId } });
          await this.audit.record(tx, {
            actorId: actor.id,
            action: 'agent_ops.implementation_started',
            entityType: 'AgentImplementationProposal',
            entityId: proposalId,
            after: {
              requestId,
              sandboxImage: availability.sandboxImage,
              pushed: false,
              merged: false,
              deployed: false,
            },
          });
        },
      );
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002')
        throw Problems.conflict(
          'implementation-in-progress',
          'Esta proposta já tem uma implementação em andamento',
        );
      throw err;
    }
  }

  async decideProposal(
    actor: AuthUser,
    id: string,
    status: ImplementationProposalStatus,
    note?: string,
  ): Promise<AgentProposalView> {
    const existing = await this.prisma.agentImplementationProposal.findUnique({
      where: { id },
      include: { finding: { select: { decision: true, decidedById: true } } },
    });
    if (!existing) throw Problems.notFound('Proposta');
    // D9: who approved the recommendation cannot authorize its implementation.
    if (status === 'AUTHORIZED' && existing.finding.decidedById === actor.id)
      throw segregation('autorizar a implementação');
    if (status === 'AUTHORIZED' && existing.finding.decision !== 'APPROVED')
      throw Problems.conflict(
        'finding-not-approved',
        'A recomendação não está mais aprovada; reaprove-a antes de autorizar a implementação',
      );
    const cleanNote = note?.trim() ? note.trim().slice(0, 500) : null;
    const updated = await this.prisma.$transaction(async (tx) => {
      const row = await tx.agentImplementationProposal.update({
        where: { id },
        data:
          status === 'PROPOSED'
            ? { status, decisionNote: null, decidedById: null, decidedAt: null }
            : { status, decisionNote: cleanNote, decidedById: actor.id, decidedAt: new Date() },
        include: proposalInclude,
      });
      await this.audit.record(tx, {
        actorId: actor.id,
        action: 'agent_ops.implementation_decided',
        entityType: 'AgentImplementationProposal',
        entityId: id,
        before: { status: existing.status },
        after: {
          status,
          findingId: existing.findingId,
          requestId: existing.requestId,
          hasNote: status !== 'PROPOSED' && cleanNote !== null,
          implementationAuthorized: status === 'AUTHORIZED',
          // Nothing runs from this step; later steps need their own authorizations.
          executionStarted: false,
          mergeAuthorized: false,
          deployAuthorized: false,
        },
      });
      return row;
    });
    return toProposal(updated);
  }

  async decide(
    actor: AuthUser,
    id: string,
    decision: RecommendationDecision,
    note?: string,
  ): Promise<AgentFindingView> {
    const existing = await this.prisma.agentFinding.findUnique({ where: { id } });
    if (!existing) throw Problems.notFound('Recomendação');
    const cleanNote = note?.trim() ? note.trim().slice(0, 500) : null;
    const updated = await this.prisma.$transaction(async (tx) => {
      const row = await tx.agentFinding.update({
        where: { id },
        data:
          decision === 'PENDING'
            ? { decision, decisionNote: null, decidedById: null, decidedAt: null }
            : { decision, decisionNote: cleanNote, decidedById: actor.id, decidedAt: new Date() },
        include: findingInclude,
      });
      await this.audit.record(tx, {
        actorId: actor.id,
        action: 'agent_ops.finding_decided',
        entityType: 'AgentFinding',
        entityId: id,
        before: { decision: existing.decision },
        after: {
          decision,
          requestId: existing.requestId,
          ref: existing.ref,
          severity: existing.severity,
          category: existing.category,
          hasNote: decision !== 'PENDING' && cleanNote !== null,
          // Approving a recommendation never authorizes implementation (ADR-0013).
          implementationAuthorized: false,
        },
      });
      return row;
    });
    return toFinding(updated);
  }

  async overview(): Promise<AgentOpsOverview> {
    const since = new Date(Date.now() - 30 * 24 * 3600 * 1000);
    const [byStatus, today, month, finished, byDecision, pending] = await Promise.all([
      this.prisma.agentRequest.groupBy({
        by: ['status'],
        where: { queuedAt: { gte: since } },
        _count: { _all: true },
      }),
      this.prisma.agentRequest.aggregate({
        _sum: { costUsd: true },
        where: { queuedAt: { gte: startOfUtcDay() } },
      }),
      this.prisma.agentRequest.aggregate({
        _sum: { costUsd: true },
        where: { queuedAt: { gte: since } },
      }),
      this.prisma.agentRequest.findMany({
        where: { queuedAt: { gte: since }, startedAt: { not: null }, finishedAt: { not: null } },
        select: { startedAt: true, finishedAt: true },
      }),
      this.prisma.agentFinding.groupBy({ by: ['decision'], _count: { _all: true } }),
      this.prisma.agentFinding.groupBy({
        by: ['severity'],
        where: { decision: 'PENDING' },
        _count: { _all: true },
      }),
    ]);
    const statusCounts = Object.fromEntries(byStatus.map((r) => [r.status, r._count._all]));
    const durations = finished.map((r) => r.finishedAt!.getTime() - r.startedAt!.getTime());
    return {
      requests30d: byStatus.reduce((s, r) => s + r._count._all, 0),
      byStatus30d: statusCounts,
      active: ACTIVE.reduce((s, st) => s + (statusCounts[st] ?? 0), 0),
      costTodayUsd: usd(today._sum.costUsd),
      cost30dUsd: usd(month._sum.costUsd),
      avgDurationMs30d: durations.length
        ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length)
        : null,
      findingsByDecision: {
        PENDING: 0,
        APPROVED: 0,
        REJECTED: 0,
        DEFERRED: 0,
        ...Object.fromEntries(byDecision.map((r) => [r.decision, r._count._all])),
      },
      findingsBySeverityPending: {
        CRITICAL: 0,
        HIGH: 0,
        MEDIUM: 0,
        LOW: 0,
        ...Object.fromEntries(pending.map((r) => [r.severity, r._count._all])),
      },
    };
  }
}

function toSummary(r: SummaryRow): AgentRequestSummary {
  return {
    id: r.id,
    prompt: r.prompt,
    status: r.status,
    requestedBy: r.requestedBy,
    model: r.model,
    maxCostUsd: usd(r.maxCostUsd),
    costUsd: usd(r.costUsd),
    inputTokens: r.inputTokens,
    outputTokens: r.outputTokens,
    taskCount: r._count.tasks,
    findingCount: r._count.findings,
    errorCode: r.errorCode,
    cancelRequested: r.cancelRequestedAt !== null,
    parentFinding: r.parentFinding,
    purpose: r.purpose,
    queuedAt: r.queuedAt.toISOString(),
    startedAt: iso(r.startedAt),
    finishedAt: iso(r.finishedAt),
  };
}

function toFinding(f: FindingRow): AgentFindingView {
  return {
    id: f.id,
    requestId: f.requestId,
    taskId: f.taskId,
    ref: f.ref,
    agentKey: f.agentKey,
    title: f.title,
    category: f.category,
    severity: f.severity,
    area: f.area,
    description: f.description,
    evidence: f.evidence,
    recommendation: f.recommendation,
    files: f.files,
    decision: f.decision,
    decisionNote: f.decisionNote,
    decidedBy: f.decidedBy,
    decidedAt: iso(f.decidedAt),
    createdAt: f.createdAt.toISOString(),
    recurrenceCount: f._count.recurrences,
    proposal: f.proposals[0] ?? null,
  };
}

function segregation(what: string): AppException {
  return new AppException(
    HttpStatus.FORBIDDEN,
    'segregation-required',
    'Outra pessoa precisa fazer este passo',
    `Quem aprovou a recomendação não pode ${what} (segregação de funções, decisão D9).`,
  );
}

function toRun(r: {
  id: string;
  requestId: string;
  proposalId: string;
  status: AgentImplementationRunView['status'];
  branch: string | null;
  baseCommit: string | null;
  commitSha: string | null;
  filesChanged: number;
  insertions: number;
  deletions: number;
  diffStat: string | null;
  patch: string | null;
  checks: unknown;
  errorCode: string | null;
  createdAt: Date;
  finishedAt: Date | null;
}): AgentImplementationRunView {
  return {
    ...r,
    checks: (r.checks as AgentImplementationRunView['checks'] | null) ?? [],
    createdAt: r.createdAt.toISOString(),
    finishedAt: iso(r.finishedAt),
  };
}

function toProposal(p: ProposalRow): AgentProposalView {
  return {
    id: p.id,
    requestId: p.requestId,
    findingId: p.findingId,
    finding: p.finding,
    summary: p.summary,
    plan: p.plan as unknown as ImplementationPlan,
    status: p.status,
    decisionNote: p.decisionNote,
    decidedBy: p.decidedBy,
    decidedAt: iso(p.decidedAt),
    createdAt: p.createdAt.toISOString(),
    latestRun: p.runs[0] ?? null,
  };
}

const sortFindings = (list: AgentFindingView[]) =>
  list.sort(
    (a, b) =>
      SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity) ||
      Number(a.ref.slice(1)) - Number(b.ref.slice(1)),
  );
