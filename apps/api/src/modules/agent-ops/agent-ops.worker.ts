import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CLAIMED_AGENT_REQUEST_STATUSES } from '@creditflow/shared';
import { SHUTDOWN_GRACE_MS, settlesWithin, startLeaseHeartbeat } from '../../common/background.js';
import type { Env } from '../../config/env.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { AgentDataService } from './agent-data.service.js';
import {
  AGENT_OPS_CLIENT,
  type AgentOpsClient,
  AgentOpsSettings,
  IMPLEMENTATION_RUNTIME,
} from './agent-ops.settings.js';
import type { ImplementationRuntime } from './implementation/executor.js';
import { finish, orchestrate } from './orchestrator.js';

/**
 * Fixed by design (ADR-0013), not configuration: the lease only detects a dead
 * worker (renewed every third of it while alive), and the per-request timeout
 * bounds one model call; the request-level limits are the AGENT_OPS_* variables.
 */
/** A request whose lease is not renewed for this long is considered interrupted. */
export const AGENT_OPS_LEASE_MS = 60_000;
const HEARTBEAT_MS = AGENT_OPS_LEASE_MS / 3;
const PER_REQUEST_TIMEOUT_MS = 120_000;
const CLAIMED = [...CLAIMED_AGENT_REQUEST_STATUSES];

/**
 * Agent Runtime (ADR-0013): runs Agentic Operations requests OUTSIDE the HTTP
 * request cycle. PostgreSQL is the queue (`FOR UPDATE SKIP LOCKED`); a claimed
 * request holds a lease renewed by a heartbeat while it runs, so a second
 * worker never takes it and a dead worker's request is detected and failed
 * (`interrupted`), never resumed (no automatic retry, like ADR-0011).
 *
 * Runs in the API process or in the separate worker process (src/worker.ts),
 * per AGENT_OPS_WORKER_POLL_MS (0 = off). On shutdown it aborts the current
 * request (FAILED/shutdown, findings kept) and waits at most SHUTDOWN_GRACE_MS.
 */
@Injectable()
export class AgentOpsWorker implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(AgentOpsWorker.name);
  private timer: NodeJS.Timeout | null = null;
  private current: Promise<unknown> = Promise.resolve();
  private stopped = false;
  private readonly shutdown = new AbortController();

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<Env, true>,
    private readonly settings: AgentOpsSettings,
    private readonly data: AgentDataService,
    @Inject(AGENT_OPS_CLIENT) private readonly client: AgentOpsClient,
    @Inject(IMPLEMENTATION_RUNTIME) private readonly implementation: ImplementationRuntime | null,
  ) {}

  onApplicationBootstrap(): void {
    const pollMs = this.config.get('AGENT_OPS_WORKER_POLL_MS', { infer: true });
    if (pollMs > 0 && this.config.get('AGENT_OPS_ENABLED', { infer: true })) this.schedule(pollMs);
  }

  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.shutdown.abort();
    if (!(await settlesWithin(this.current, SHUTDOWN_GRACE_MS)))
      this.logger.warn('Agent ops request still running at shutdown; its lease will expire');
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
    if (this.shutdown.signal.aborted) return null;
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

    const stopHeartbeat = startLeaseHeartbeat({
      intervalMs: HEARTBEAT_MS,
      renew: () =>
        this.prisma.agentRequest.updateMany({
          where: { id: requestId, status: { in: CLAIMED } },
          data: { leaseExpiresAt: new Date(Date.now() + AGENT_OPS_LEASE_MS) },
        }),
      onError: (err) => this.logger.warn({ err, requestId }, 'Agent ops heartbeat failed'),
    });
    try {
      await orchestrate(
        {
          db: this.prisma,
          client: this.client,
          sourceDir: this.settings.sourceDir(),
          data: this.data,
          implementation: this.implementation,
          requestTimeoutMs: PER_REQUEST_TIMEOUT_MS,
          signal: this.shutdown.signal,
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
      stopHeartbeat();
    }
    return requestId;
  }

  /** Active requests whose lease expired: their worker died. Failed, never resumed. */
  async failInterrupted(): Promise<number> {
    const stale = await this.prisma.agentRequest.findMany({
      where: {
        status: { in: CLAIMED },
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
