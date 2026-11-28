import { existsSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import {
  ALLOWED_AI_MODELS,
  type BuilderInsight,
  type BuilderRun,
  BuilderTrigger,
  type InsightStatus,
} from '@creditflow/shared';
import { HttpStatus, Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AppException, Problems } from '../../common/http/app-exception.js';
import type { Env } from '../../config/env.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { REPO_ROOT } from '../../infra/storage/storage.module.js';
import { AuditService } from '../audit/audit.service.js';
import type { AuthUser } from '../auth/auth-user.js';
import {
  BuilderBusyError,
  type BuilderRunConfig,
  executeBuilderRun,
  failInterruptedBuilderRuns,
  queueBuilderRun,
} from './builder-runner.js';

/** Model client of the builder; null without ANTHROPIC_API_KEY. Tests inject a scripted fake. */
export type BuilderClient = Pick<Anthropic, 'messages'> | null;
export const BUILDER_CLIENT = Symbol('BUILDER_CLIENT');
export function builderClientFactory(config: ConfigService<Env, true>): BuilderClient {
  const apiKey = config.get('ANTHROPIC_API_KEY', { infer: true });
  return apiKey ? new Anthropic({ apiKey, maxRetries: 1, timeout: 120_000 }) : null;
}

export interface BuilderConfigView {
  available: boolean;
  reason: string | null;
  model: string;
  maxCostUsd: number;
}

const runSelect = {
  id: true,
  trigger: true,
  status: true,
  model: true,
  inputTokens: true,
  outputTokens: true,
  costUsd: true,
  errorCode: true,
  summary: true,
  queuedAt: true,
  startedAt: true,
  finishedAt: true,
  requestedBy: { select: { id: true, name: true } },
  _count: { select: { insights: true } },
} as const;

/**
 * Builder (ADR-0012): admin-triggered agent that reads this repository and
 * records improvement insights. Runs in the API process, one at a time, with
 * a cost limit. Needs ANTHROPIC_API_KEY and the source code on disk.
 */
@Injectable()
export class BuilderService implements OnModuleInit {
  private readonly logger = new Logger(BuilderService.name);
  private readonly running = new Set<Promise<void>>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly config: ConfigService<Env, true>,
    @Inject(BUILDER_CLIENT) private readonly client: BuilderClient,
  ) {}

  async onModuleInit(): Promise<void> {
    const failed = await failInterruptedBuilderRuns(this.prisma);
    if (failed) this.logger.warn({ runs: failed }, 'Interrupted builder runs marked as failed');
  }

  private sourceDir(): string {
    const dir = this.config.get('BUILDER_SOURCE_DIR', { infer: true });
    return dir ? (isAbsolute(dir) ? resolve(dir) : resolve(REPO_ROOT, dir)) : REPO_ROOT;
  }

  configView(): BuilderConfigView {
    const reason = !this.client
      ? 'Defina ANTHROPIC_API_KEY no ambiente da API.'
      : !existsSync(join(this.sourceDir(), 'package.json'))
        ? 'O código-fonte do projeto não está disponível neste servidor (BUILDER_SOURCE_DIR).'
        : null;
    return {
      available: reason === null,
      reason,
      model: ALLOWED_AI_MODELS[0],
      maxCostUsd: this.config.get('BUILDER_MAX_COST_USD', { infer: true }),
    };
  }

  async start(actor: AuthUser): Promise<BuilderRun> {
    const view = this.configView();
    if (!view.available) {
      throw new AppException(
        HttpStatus.SERVICE_UNAVAILABLE,
        'builder-unavailable',
        'Builder indisponível',
        view.reason ?? undefined,
      );
    }
    let run;
    try {
      run = await queueBuilderRun(this.prisma, {
        trigger: BuilderTrigger.WEB,
        requestedById: actor.id,
        model: view.model,
      });
    } catch (err) {
      if (err instanceof BuilderBusyError)
        throw Problems.conflict(
          'builder-in-progress',
          'Já existe uma análise do builder em andamento',
        );
      throw err;
    }
    const cfg: BuilderRunConfig = {
      client: this.client!,
      model: view.model,
      sourceDir: this.sourceDir(),
      maxTurns: this.config.get('BUILDER_MAX_TURNS', { infer: true }),
      maxCostUsd: view.maxCostUsd,
    };
    const job = executeBuilderRun(this.prisma, run.id, cfg)
      .catch((err: unknown) => this.logger.error({ err, runId: run.id }, 'Builder run crashed'))
      .finally(() => this.running.delete(job));
    this.running.add(job);
    return this.getRun(run.id);
  }

  /** For tests and graceful shutdown: resolves when no run of this process is in progress. */
  async idle(): Promise<void> {
    await Promise.all([...this.running]);
  }

  async listRuns(): Promise<BuilderRun[]> {
    const runs = await this.prisma.builderRun.findMany({
      orderBy: { queuedAt: 'desc' },
      take: 20,
      select: runSelect,
    });
    return runs.map(toRun);
  }

  async getRun(id: string): Promise<BuilderRun> {
    const run = await this.prisma.builderRun.findUnique({ where: { id }, select: runSelect });
    if (!run) throw Problems.notFound('Execução do builder');
    return toRun(run);
  }

  async listInsights(filter: {
    status?: InsightStatus;
    runId?: string;
  }): Promise<BuilderInsight[]> {
    const rows = await this.prisma.builderInsight.findMany({
      where: { status: filter.status, runId: filter.runId },
      // Sorted in the database BEFORE the limit (PostgreSQL orders enums by
      // declaration: HIGH, MEDIUM, LOW), so an old HIGH is never cut off.
      // Found by the builder itself in its first real run.
      orderBy: [{ priority: 'asc' }, { createdAt: 'desc' }],
      take: 200,
      include: { reviewedBy: { select: { id: true, name: true } } },
    });
    return rows.map((r): BuilderInsight => ({
      id: r.id,
      runId: r.runId,
      title: r.title,
      category: r.category,
      priority: r.priority,
      area: r.area,
      description: r.description,
      rationale: r.rationale,
      suggestion: r.suggestion,
      files: r.files,
      status: r.status,
      reviewedBy: r.reviewedBy,
      reviewedAt: r.reviewedAt?.toISOString() ?? null,
      createdAt: r.createdAt.toISOString(),
    }));
  }

  async review(actor: AuthUser, id: string, status: InsightStatus): Promise<BuilderInsight> {
    const existing = await this.prisma.builderInsight.findUnique({ where: { id } });
    if (!existing) throw Problems.notFound('Insight');
    await this.prisma.$transaction(async (tx) => {
      await tx.builderInsight.update({
        where: { id },
        data:
          status === 'NEW'
            ? { status, reviewedById: null, reviewedAt: null }
            : { status, reviewedById: actor.id, reviewedAt: new Date() },
      });
      await this.audit.record(tx, {
        actorId: actor.id,
        action: 'builder.insight_reviewed',
        entityType: 'BuilderInsight',
        entityId: id,
        before: { status: existing.status },
        after: { status, runId: existing.runId, category: existing.category },
      });
    });
    const [updated] = await this.listInsights({ runId: existing.runId }).then((l) =>
      l.filter((i) => i.id === id),
    );
    return updated!;
  }
}

type RunRow = {
  id: string;
  trigger: BuilderRun['trigger'];
  status: BuilderRun['status'];
  model: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: { toFixed(n: number): string } | null;
  errorCode: string | null;
  summary: string | null;
  queuedAt: Date;
  startedAt: Date | null;
  finishedAt: Date | null;
  requestedBy: { id: string; name: string } | null;
  _count: { insights: number };
};

function toRun(r: RunRow): BuilderRun {
  return {
    id: r.id,
    trigger: r.trigger,
    status: r.status,
    requestedBy: r.requestedBy,
    model: r.model,
    inputTokens: r.inputTokens,
    outputTokens: r.outputTokens,
    costUsd: r.costUsd?.toFixed(6) ?? null,
    errorCode: r.errorCode,
    summary: r.summary,
    insightCount: r._count.insights,
    queuedAt: r.queuedAt.toISOString(),
    startedAt: r.startedAt?.toISOString() ?? null,
    finishedAt: r.finishedAt?.toISOString() ?? null,
  };
}
