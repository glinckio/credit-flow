import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../../config/env.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { AGENT_OPS_CLIENT, type AgentOpsClient, AgentOpsSettings } from './agent-ops.settings.js';
import { finish, orchestrate } from './orchestrator.js';

/** A request whose lease is not renewed for this long is considered interrupted. */
export const AGENT_OPS_LEASE_MS = 60_000;
const HEARTBEAT_MS = AGENT_OPS_LEASE_MS / 3;
const PER_REQUEST_TIMEOUT_MS = 120_000;

/**
 * Agent Runtime (ADR-0013): runs Agentic Operations requests OUTSIDE the HTTP
 * request cycle. PostgreSQL is the queue (`FOR UPDATE SKIP LOCKED`); a claimed
 * request holds a lease renewed by a heartbeat while it runs, so a second
 * worker never takes it and a dead worker's request is detected and failed
 * (`interrupted`), never resumed (no automatic retry, like ADR-0011).
 *
 * Phase 1: hosted in the API process (poll interval AGENT_OPS_WORKER_POLL_MS,
 * 0 = off). Phase 2 adds a separate worker process with the same code.
 */
@Injectable()
export class AgentOpsWorker implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(AgentOpsWorker.name);
  private timer: NodeJS.Timeout | null = null;
  private current: Promise<unknown> = Promise.resolve();
  private stopped = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<Env, true>,
    private readonly settings: AgentOpsSettings,
    @Inject(AGENT_OPS_CLIENT) private readonly client: AgentOpsClient,
  ) {}

  onApplicationBootstrap(): void {
    const pollMs = this.config.get('AGENT_OPS_WORKER_POLL_MS', { infer: true });
    if (pollMs > 0 && this.config.get('AGENT_OPS_ENABLED', { infer: true })) this.schedule(pollMs);
  }

  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    await this.current.catch(() => undefined);
  }

  private schedule(pollMs: number): void {
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      this.current = this.drain()
        .catch((err: unknown) => this.logger.error({ err }, 'Agent ops worker tick failed'))
        .finally(() => this.schedule(pollMs));
    }, pollMs);
  }

  private async drain(): Promise<void> {
    while (!this.stopped && (await this.runOnce())) {
      /* drain the queue */
    }
  }

  /**
   * Fails interrupted requests, then claims and runs the oldest queued one.
   * Returns its id, or null when there is nothing to run. Public so tests can
   * drive the worker deterministically.
   */
  async runOnce(): Promise<string | null> {
    await this.failInterrupted();
    if (!this.client || !this.settings.view().available) return null;
    const claimed = await this.prisma.$queryRaw<{ id: string }[]>`
      UPDATE "agent_requests"
         SET "status" = 'PLANNING',
             "started_at" = now(),
             "lease_expires_at" = now() + (${AGENT_OPS_LEASE_MS}::int * interval '1 millisecond')
       WHERE "id" = (
         SELECT "id" FROM "agent_requests"
          WHERE "status" = 'QUEUED' AND "cancel_requested_at" IS NULL
          ORDER BY "queued_at"
          LIMIT 1
          FOR UPDATE SKIP LOCKED)
      RETURNING "id"`;
    const requestId = claimed[0]?.id;
    if (!requestId) return null;

    const heartbeat = setInterval(() => {
      void this.prisma.$executeRaw`
        UPDATE "agent_requests"
           SET "lease_expires_at" = now() + (${AGENT_OPS_LEASE_MS}::int * interval '1 millisecond')
         WHERE "id" = ${requestId}::uuid
           AND "status" IN ('PLANNING', 'RUNNING', 'CONSOLIDATING')`.catch((err: unknown) =>
        this.logger.warn({ err, requestId }, 'Agent ops heartbeat failed'),
      );
    }, HEARTBEAT_MS);
    try {
      await orchestrate(
        {
          db: this.prisma,
          client: this.client,
          sourceDir: this.settings.sourceDir(),
          requestTimeoutMs: PER_REQUEST_TIMEOUT_MS,
        },
        requestId,
      );
    } catch (err) {
      this.logger.error({ err, requestId }, 'Agent ops request failed unexpectedly');
      const req = await this.prisma.agentRequest.findUnique({ where: { id: requestId } });
      await finish({ db: this.prisma }, requestId, 'FAILED', 'internal-error', {
        inputTokens: req?.inputTokens ?? 0,
        outputTokens: req?.outputTokens ?? 0,
        costUsd: Number(req?.costUsd ?? 0),
      });
    } finally {
      clearInterval(heartbeat);
    }
    return requestId;
  }

  /** Active requests whose lease expired: their worker died. Failed, never resumed. */
  async failInterrupted(): Promise<number> {
    const stale = await this.prisma.agentRequest.findMany({
      where: {
        status: { in: ['PLANNING', 'RUNNING', 'CONSOLIDATING'] },
        leaseExpiresAt: { lt: new Date() },
      },
      select: { id: true, inputTokens: true, outputTokens: true, costUsd: true },
    });
    let failed = 0;
    for (const r of stale) {
      const done = await finish({ db: this.prisma }, r.id, 'FAILED', 'interrupted', {
        inputTokens: r.inputTokens,
        outputTokens: r.outputTokens,
        costUsd: Number(r.costUsd),
      });
      if (done) failed++;
    }
    if (failed) this.logger.warn({ requests: failed }, 'Interrupted agent ops requests failed');
    return failed;
  }
}
