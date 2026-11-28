import type Anthropic from '@anthropic-ai/sdk';
import { BuilderRunStatus, type BuilderTrigger } from '@creditflow/shared';
import { Prisma, type PrismaClient } from '../../generated/prisma/client.js';
import { runBuilderAgent } from './builder-agent.js';

type Db = Pick<PrismaClient, 'builderRun' | 'builderInsight' | 'auditEvent' | '$transaction'>;

export interface BuilderRunConfig {
  client: Pick<Anthropic, 'messages'>;
  model: string;
  sourceDir: string;
  maxTurns: number;
  maxCostUsd: number;
}

/** Thrown when another builder run is queued or running (partial unique index). */
export class BuilderBusyError extends Error {}

/** Creates the run row (QUEUED). One active run at a time, enforced by the database. */
export async function queueBuilderRun(
  db: Db,
  o: { trigger: BuilderTrigger; requestedById: string | null; model: string },
) {
  try {
    return await db.$transaction(async (tx) => {
      const run = await tx.builderRun.create({
        data: { trigger: o.trigger, requestedById: o.requestedById, model: o.model },
      });
      await tx.auditEvent.create({
        data: {
          actorId: o.requestedById,
          action: 'builder.run_requested',
          entityType: 'BuilderRun',
          entityId: run.id,
          after: { trigger: o.trigger, model: o.model },
        },
      });
      return run;
    });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002')
      throw new BuilderBusyError('Já existe uma análise do builder em andamento.');
    throw err;
  }
}

/** Runs the agent for a queued run and stores the outcome. Never throws for agent problems. */
export async function executeBuilderRun(
  db: Db,
  runId: string,
  cfg: BuilderRunConfig,
): Promise<void> {
  await db.builderRun.update({
    where: { id: runId },
    data: { status: BuilderRunStatus.RUNNING, startedAt: new Date() },
  });
  let status: BuilderRunStatus = BuilderRunStatus.FAILED;
  let errorCode: string | null = 'internal-error';
  let summary: string | null = null;
  let usage = { inputTokens: 0, outputTokens: 0, costUsd: 0 };
  let insightCount = 0;
  try {
    const { agent, insights } = await runBuilderAgent(cfg);
    usage = { ...agent.usage, costUsd: agent.costUsd };
    summary = agent.finalText.slice(0, 2000) || null;
    insightCount = insights.length;
    if (insights.length) {
      await db.builderInsight.createMany({ data: insights.map((i) => ({ ...i, runId })) });
      status = BuilderRunStatus.SUCCEEDED;
      // Stopped by a limit but produced something: success, with the reason in the summary.
      if (agent.stop !== 'done')
        summary =
          `${summary ?? ''}\n(Interrompido: ${agent.stop === 'budget' ? 'limite de custo' : agent.stop === 'max_turns' ? 'limite de turnos' : agent.stop}.)`.trim();
    } else {
      errorCode =
        agent.stop === 'error'
          ? 'provider-error'
          : agent.stop === 'refusal'
            ? 'refused'
            : 'no-insights';
    }
  } catch (err) {
    errorCode =
      err instanceof Error && /repositório|Caminho/.test(err.message)
        ? 'source-unavailable'
        : 'internal-error';
  }
  await db.$transaction(async (tx) => {
    await tx.builderRun.update({
      where: { id: runId },
      data: {
        status,
        errorCode: status === BuilderRunStatus.FAILED ? errorCode : null,
        summary,
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        costUsd: new Prisma.Decimal(usage.costUsd.toFixed(6)),
        finishedAt: new Date(),
      },
    });
    await tx.auditEvent.create({
      data: {
        actorId: null,
        action: status === BuilderRunStatus.FAILED ? 'builder.run_failed' : 'builder.run_completed',
        entityType: 'BuilderRun',
        entityId: runId,
        after: {
          status,
          errorCode: status === BuilderRunStatus.FAILED ? errorCode : null,
          insights: insightCount,
          inputTokens: usage.inputTokens,
          outputTokens: usage.outputTokens,
          costUsd: Number(usage.costUsd.toFixed(6)),
        },
      },
    });
  });
}

/** WEB runs left QUEUED/RUNNING by a stopped API are failed, never resumed (CLI runs are not touched). */
export async function failInterruptedBuilderRuns(db: Db): Promise<number> {
  const { count } = await db.builderRun.updateMany({
    where: {
      trigger: 'WEB',
      status: { in: [BuilderRunStatus.QUEUED, BuilderRunStatus.RUNNING] },
    },
    data: { status: BuilderRunStatus.FAILED, errorCode: 'interrupted', finishedAt: new Date() },
  });
  return count;
}
