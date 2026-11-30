import { readFile, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { AiMetrics } from '@creditflow/shared';
import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { REPO_ROOT } from '../../infra/storage/storage.module.js';
import { AiMetricsService } from '../ai-analysis/ai-metrics.service.js';

/**
 * Operational data for the Agentic Operations specialists (ADR-0013, Phase 3).
 *
 * AGGREGATES ONLY. Every method returns counts, rates, costs, versions, names
 * of checks or titles written by agents — never customer data, document
 * content, extracted values, free-text comments or file names typed by users.
 * An integration test seeds personal data and asserts none of it comes out.
 */

export interface PreviousFinding {
  ref: string;
  requestId: string;
  agentKey: string;
  severity: string;
  category: string;
  title: string;
  files: string[];
  decision: string;
  decidedAt: string | null;
  createdAt: string;
}

export interface AgentOpsStats {
  days: number;
  requests: { total: number; byStatus: Record<string, number>; costUsd: string };
  agents: Array<{
    agentKey: string;
    tasks: number;
    byStatus: Record<string, number>;
    byStopReason: Record<string, number>;
    avgTurns: number | null;
    costUsd: string;
    findings: number;
  }>;
  findingsByDecision: Record<string, number>;
}

export interface RoleAgentReportSummary {
  generatedAt: string;
  model: string;
  agentCostUsd: number;
  productCostUsd: number;
  scenarios: Array<{ id: string; title: string; checks: Array<{ name: string; ok: boolean }> }>;
  permissions: Array<{ name: string; ok: boolean }>;
}

/** Same seam the tools use; tests can substitute it. */
export interface AgentDataSource {
  aiMetrics(days: number): Promise<AiMetrics>;
  agentOpsStats(days: number): Promise<AgentOpsStats>;
  previousFindings(filter: {
    decision?: string;
    category?: string;
    excludeRequestId?: string;
    limit?: number;
  }): Promise<PreviousFinding[]>;
  latestRoleAgentReport(): Promise<RoleAgentReportSummary | null>;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const REPORTS_DIR = resolve(REPO_ROOT, 'var/agents/reports');
const count = <T extends string>(rows: Array<{ k: T | null; n: number }>) =>
  Object.fromEntries(rows.filter((r) => r.k !== null).map((r) => [r.k, r.n])) as Record<
    string,
    number
  >;

@Injectable()
export class AgentDataService implements AgentDataSource {
  constructor(
    private readonly prisma: PrismaService,
    private readonly metrics: AiMetricsService,
  ) {}

  /** Same aggregates the admin sees in "Métricas da IA" (no extracted content). */
  aiMetrics(days: number): Promise<AiMetrics> {
    return this.metrics.metrics(days);
  }

  async agentOpsStats(days: number): Promise<AgentOpsStats> {
    const since = new Date(Date.now() - days * DAY_MS);
    const [reqByStatus, reqCost, taskRows, findingsByAgent, byDecision] = await Promise.all([
      this.prisma.agentRequest.groupBy({
        by: ['status'],
        where: { queuedAt: { gte: since } },
        _count: { _all: true },
      }),
      this.prisma.agentRequest.aggregate({
        _sum: { costUsd: true },
        where: { queuedAt: { gte: since } },
      }),
      this.prisma.agentTask.groupBy({
        by: ['agentKey', 'status', 'stopReason'],
        where: { request: { queuedAt: { gte: since } } },
        _count: { _all: true },
        _sum: { turns: true, costUsd: true },
      }),
      this.prisma.agentFinding.groupBy({
        by: ['agentKey'],
        where: { request: { queuedAt: { gte: since } } },
        _count: { _all: true },
      }),
      this.prisma.agentFinding.groupBy({ by: ['decision'], _count: { _all: true } }),
    ]);
    const agents = new Map<
      string,
      AgentOpsStats['agents'][number] & { turns: number; cost: number }
    >();
    for (const r of taskRows) {
      const a = agents.get(r.agentKey) ?? {
        agentKey: r.agentKey,
        tasks: 0,
        byStatus: {},
        byStopReason: {},
        avgTurns: null,
        costUsd: '0',
        findings: 0,
        turns: 0,
        cost: 0,
      };
      a.tasks += r._count._all;
      a.byStatus[r.status] = (a.byStatus[r.status] ?? 0) + r._count._all;
      const stop = r.stopReason ?? 'not-run';
      a.byStopReason[stop] = (a.byStopReason[stop] ?? 0) + r._count._all;
      a.turns += r._sum.turns ?? 0;
      a.cost += Number(r._sum.costUsd ?? 0);
      agents.set(r.agentKey, a);
    }
    for (const f of findingsByAgent) {
      const a = agents.get(f.agentKey);
      if (a) a.findings = f._count._all;
    }
    return {
      days,
      requests: {
        total: reqByStatus.reduce((s, r) => s + r._count._all, 0),
        byStatus: count(reqByStatus.map((r) => ({ k: r.status, n: r._count._all }))),
        costUsd: Number(reqCost._sum.costUsd ?? 0).toFixed(6),
      },
      agents: [...agents.values()].map(({ turns, cost, ...a }) => ({
        ...a,
        avgTurns: a.tasks ? Math.round((turns / a.tasks) * 10) / 10 : null,
        costUsd: cost.toFixed(6),
      })),
      findingsByDecision: count(byDecision.map((r) => ({ k: r.decision, n: r._count._all }))),
    };
  }

  async previousFindings(filter: {
    decision?: string;
    category?: string;
    excludeRequestId?: string;
    limit?: number;
  }): Promise<PreviousFinding[]> {
    const rows = await this.prisma.agentFinding.findMany({
      where: {
        decision: filter.decision as never,
        category: filter.category as never,
        requestId: filter.excludeRequestId ? { not: filter.excludeRequestId } : undefined,
      },
      orderBy: { createdAt: 'desc' },
      take: Math.min(Math.max(filter.limit ?? 40, 1), 100),
      // Deliberately no description, evidence or decision note (free text).
      select: {
        ref: true,
        requestId: true,
        agentKey: true,
        severity: true,
        category: true,
        title: true,
        files: true,
        decision: true,
        decidedAt: true,
        createdAt: true,
      },
    });
    return rows.map((r) => ({
      ...r,
      decidedAt: r.decidedAt?.toISOString() ?? null,
      createdAt: r.createdAt.toISOString(),
    }));
  }

  /**
   * Latest role-agent QA report (ADR-0012, var/agents/reports/*.json): scenario
   * and check NAMES with pass/fail and costs. Check details and agent narratives
   * are dropped (they may quote the synthetic personas).
   */
  async latestRoleAgentReport(dir = REPORTS_DIR): Promise<RoleAgentReportSummary | null> {
    const files = await readdir(dir).catch(() => [] as string[]);
    const latest = files
      .filter((f) => f.endsWith('.json'))
      .sort()
      .at(-1);
    if (!latest) return null;
    const raw = JSON.parse(await readFile(join(dir, latest), 'utf8')) as {
      model?: unknown;
      agentCostUsd?: unknown;
      productCostUsd?: unknown;
      scenarios?: Array<{
        id?: unknown;
        title?: unknown;
        checks?: Array<{ name?: unknown; ok?: unknown }>;
      }>;
      permissions?: Array<{ name?: unknown; ok?: unknown }>;
    };
    const str = (v: unknown, max = 160) => (typeof v === 'string' ? v.slice(0, max) : '');
    return {
      generatedAt: latest.replace(/\.json$/, ''),
      model: str(raw.model, 60),
      agentCostUsd: Number(raw.agentCostUsd ?? 0),
      productCostUsd: Number(raw.productCostUsd ?? 0),
      scenarios: (raw.scenarios ?? []).map((s) => ({
        id: str(s.id, 80),
        title: str(s.title),
        checks: (s.checks ?? []).map((c) => ({ name: str(c.name), ok: c.ok === true })),
      })),
      permissions: (raw.permissions ?? []).map((c) => ({ name: str(c.name), ok: c.ok === true })),
    };
  }
}
