import type Anthropic from '@anthropic-ai/sdk';
import {
  ACTIVE_AGENT_REQUEST_STATUSES,
  type AgentFindingCategory,
  type AgentFindingSeverity,
  type AgentReport,
  AgentRequestStatus,
  AgentTaskStatus,
  requestCostUsd,
} from '@creditflow/shared';
import { Prisma, type PrismaClient } from '../../generated/prisma/client.js';
import { type AgentRunResult, runToolAgent } from '../../common/ai/tool-agent.js';
import { structuredCall } from '../../common/ai/structured-call.js';
import { RepositorySandbox } from '../../common/ai/repository-sandbox.js';
import {
  IMPLEMENTATION_PLANNER,
  PLANNABLE_AGENTS,
  agentByKey,
  systemPromptFor,
} from './agent-registry.js';
import type { AgentDataSource } from './agent-data.service.js';
import { buildTaskMessage } from './context.js';
import { type DedupCandidate, duplicateMessage, findDuplicate } from './dedup.js';
import { type ImplementationRuntime, executeImplementation } from './implementation/executor.js';
import type { ProposalSink } from './proposal.js';
import {
  type FindingForReport,
  type Plan,
  followUpPlan,
  proposalPlan,
  REPORT_SYSTEM_PROMPT,
  deterministicPlan,
  deterministicReport,
  planSchema,
  planSystemPrompt,
  planUserMessage,
  reportSchema,
  reportUserMessage,
  validatePlan,
  validateReport,
} from './planning.js';
import { type FindingDraft, buildTools, summarizeToolInput } from './tool-registry.js';

/**
 * Orchestrator (ADR-0013): plan → delegate → consolidate, for ONE request.
 *
 * - The model proposes the plan and the consolidated report (structured
 *   output, validated by code, deterministic fallbacks). Control flow, limits
 *   and persistence are code.
 * - Specialists never talk to each other: each task runs alone, with its own
 *   tools from the registry; the only thing carried between tasks is the list
 *   of finding titles, built by the Context Builder.
 * - Limits: request cost ceiling (split among the remaining tasks, with a
 *   reserve for the consolidation), wall-clock deadline, turns per task,
 *   cooperative cancellation checked before every model request.
 * - Findings and the tool trace are persisted as they happen: a crash keeps them.
 * - Never throws for model/provider problems; unexpected errors propagate to
 *   the worker, which fails the request.
 */

type Db = Pick<
  PrismaClient,
  | 'agentRequest'
  | 'agentTask'
  | 'agentToolCall'
  | 'agentFinding'
  | 'agentFindingRecurrence'
  | 'agentImplementationProposal'
  | 'agentImplementationRun'
  | 'auditEvent'
  | '$transaction'
>;

export interface OrchestratorDeps {
  db: Db;
  client: Pick<Anthropic, 'messages'>;
  sourceDir: string;
  /** Aggregated operational data for the data tools (Phase 3). */
  data: AgentDataSource;
  /** Per model request. */
  requestTimeoutMs: number;
  /**
   * Process shutdown (worker's onModuleDestroy): stops at the next checkpoint,
   * aborts the in-flight model request and ends the request as FAILED/shutdown,
   * keeping what was found. Never resumed (no automatic retry).
   */
  signal?: AbortSignal;
  /** Phase 6: sandbox, implementation agent and git workspace; null when unavailable. */
  implementation?: ImplementationRuntime | null;
}

const ACTIVE = ACTIVE_AGENT_REQUEST_STATUSES;
/** Kept for the consolidation call. */
const reserveFor = (maxCost: number) => Math.min(0.05, maxCost * 0.15);
/** Below this per-task budget a specialist cannot do useful work. */
const MIN_TASK_BUDGET_USD = 0.002;

class Interrupted extends Error {}

/** Sent once when a specialist is about to run out of turns or budget (ADR-0013, Phase 2). */
const WRAP_UP_REMINDER =
  'Atenção: esta tarefa está perto do limite de turnos ou de orçamento. Registre AGORA, com submit_finding, os achados que já têm evidência e depois finalize com o resumo. Não comece novas leituras.';

export async function orchestrate(deps: OrchestratorDeps, requestId: string): Promise<void> {
  const { db, client } = deps;
  const req = await db.agentRequest.findUniqueOrThrow({
    where: { id: requestId },
    include: { parentFinding: true },
  });
  const parent = req.parentFinding;
  const model = req.model;
  const maxCost = Number(req.maxCostUsd);
  const deadlineAt = (req.startedAt ?? new Date()).getTime() + req.timeoutMs;
  const usage = { inputTokens: 0, outputTokens: 0, costUsd: 0 };

  const cancelRequested = async () =>
    (
      await db.agentRequest.findUnique({
        where: { id: requestId },
        select: { cancelRequestedAt: true },
      })
    )?.cancelRequestedAt != null;
  const shuttingDown = () => deps.signal?.aborted === true;
  /** Admin cancellation or process shutdown: stop before the next model request. */
  const stopRequested = async () => shuttingDown() || (await cancelRequested());

  /** Moves the request forward only while it is still active (an interrupted run is never revived). */
  const setStatus = async (
    status: AgentRequestStatus,
    data: Prisma.AgentRequestUpdateManyMutationInput = {},
  ) => {
    const { count } = await db.agentRequest.updateMany({
      where: { id: requestId, status: { in: [...ACTIVE] } },
      data: { status, ...data },
    });
    if (count === 0) throw new Interrupted();
  };
  const persistUsage = () =>
    db.agentRequest.updateMany({
      where: { id: requestId, status: { in: [...ACTIVE] } },
      data: {
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        costUsd: new Prisma.Decimal(usage.costUsd.toFixed(6)),
      },
    });
  const addUsage = (input: number, output: number, cost: number) => {
    usage.inputTokens += input;
    usage.outputTokens += output;
    usage.costUsd += cost;
  };

  /** Phase 6: no planner, no specialists — the executor drives one sandboxed agent. */
  const runImplementation = async () => {
    await setStatus(AgentRequestStatus.RUNNING, {
      planSource: 'DETERMINISTIC',
      planSummary:
        'Implementação da proposta autorizada em cópia isolada; verificações no sandbox; resultado num branch local.',
    });
    if (!deps.implementation) {
      await db.agentImplementationRun.updateMany({
        where: { requestId, status: { in: ['QUEUED', 'RUNNING'] } },
        data: { status: 'FAILED', errorCode: 'implementation-unavailable', finishedAt: new Date() },
      });
      await finish(deps, requestId, 'FAILED', 'implementation-unavailable', usage);
      return;
    }
    // Admin cancellation is a database flag: polled into an AbortSignal.
    const cancel = new AbortController();
    const poll = setInterval(() => {
      void cancelRequested().then(
        (c) => c && cancel.abort(),
        () => undefined,
      );
    }, 3000);
    const signal = deps.signal ? AbortSignal.any([cancel.signal, deps.signal]) : cancel.signal;
    try {
      const out = await executeImplementation({
        db,
        runtime: deps.implementation,
        repoRoot: deps.sourceDir,
        model,
        requestId,
        maxTurns: Math.min(100, req.maxTurnsPerTask * 3),
        maxBudgetUsd: maxCost,
        deadlineAt,
        signal,
      });
      addUsage(out.usage.inputTokens, out.usage.outputTokens, out.usage.costUsd);
      const run = await db.agentImplementationRun.findUnique({ where: { requestId } });
      await db.auditEvent.create({
        data: {
          actorId: null,
          action: 'agent_ops.implementation_finished',
          entityType: 'AgentImplementationRun',
          entityId: run?.id ?? requestId,
          after: {
            status: run?.status ?? out.status,
            branch: run?.branch ?? null,
            commitSha: run?.commitSha ?? null,
            checks: ((run?.checks ?? []) as Array<{ name: string; ok: boolean }>).map(
              (c) => `${c.name}=${c.ok ? 'ok' : 'fail'}`,
            ),
            // Phase 6 never leaves the machine and never integrates.
            pushed: false,
            merged: false,
            deployed: false,
          },
        },
      });
      if (deps.signal?.aborted) await finish(deps, requestId, 'FAILED', 'shutdown', usage);
      else if (out.status === 'CANCELLED') await finish(deps, requestId, 'CANCELLED', null, usage);
      else if (out.status === 'FAILED')
        await finish(deps, requestId, 'FAILED', out.errorCode, usage);
      else
        await finish(
          deps,
          requestId,
          out.status === 'SUCCEEDED' ? 'SUCCEEDED' : 'PARTIAL',
          null,
          usage,
        );
    } finally {
      clearInterval(poll);
    }
  };

  try {
    if (req.purpose === 'IMPLEMENTATION') {
      await runImplementation();
      return;
    }
    // ─────────────────────────────── plan ───────────────────────────────
    await setStatus(AgentRequestStatus.PLANNING);
    if (await stopRequested()) {
      if (shuttingDown()) await finish(deps, requestId, 'FAILED', 'shutdown', usage);
      else await finish(deps, requestId, 'CANCELLED', null, usage);
      return;
    }

    let plan: Plan;
    if (req.purpose === 'PROPOSAL' && parent) {
      // Phase 5: the implementation planner writes one proposal; no planner call.
      plan = proposalPlan(parent, IMPLEMENTATION_PLANNER);
    } else if (parent) {
      // "Investigar mais": one task for the agent that found it, no planner call.
      plan = followUpPlan(parent, PLANNABLE_AGENTS);
    } else {
      const planCall = await structuredCall(client, {
        model,
        effort: 'low',
        timeoutMs: deps.requestTimeoutMs,
        signal: deps.signal,
        maxTokens: 4000,
        system: planSystemPrompt(PLANNABLE_AGENTS, req.maxTasks),
        content: [{ type: 'text', text: planUserMessage(req.prompt) }],
        schema: planSchema(PLANNABLE_AGENTS),
      });
      addUsage(
        planCall.usage.inputTokens,
        planCall.usage.outputTokens,
        requestCostUsd(model, planCall.usage.inputTokens, planCall.usage.outputTokens),
      );
      if (planCall.kind === 'ok') {
        const v = validatePlan(planCall.output, PLANNABLE_AGENTS, req.maxTasks);
        plan = v.ok
          ? v.plan
          : deterministicPlan(
              req.prompt,
              PLANNABLE_AGENTS,
              req.maxTasks,
              `plano do modelo inválido: ${v.reason}`,
            );
      } else {
        plan = deterministicPlan(
          req.prompt,
          PLANNABLE_AGENTS,
          req.maxTasks,
          `falha do provedor: ${planCall.code}`,
        );
      }
    }
    await db.$transaction(async (tx) => {
      await tx.agentTask.createMany({
        data: plan.tasks.map((t, i) => ({
          requestId,
          seq: i + 1,
          agentKey: t.agentKey,
          agentVersion: agentByKey(t.agentKey)!.version,
          objective: t.objective,
        })),
      });
    });
    await setStatus(AgentRequestStatus.RUNNING, {
      planSource: plan.source,
      planSummary: plan.summary || null,
    });
    await persistUsage();

    // ─────────────────────────────── delegate ───────────────────────────────
    const repo = await RepositorySandbox.open(deps.sourceDir);
    const tasks = await db.agentTask.findMany({ where: { requestId }, orderBy: { seq: 'asc' } });
    const recorded: Array<{ ref: string; agentKey: string; title: string }> = [];
    // Earlier findings, whatever the human decision: context by decision + duplicate check.
    const earlier = await db.agentFinding.findMany({
      where: { requestId: { not: requestId } },
      orderBy: { createdAt: 'desc' },
      take: 300,
      select: { id: true, ref: true, title: true, files: true, category: true, decision: true },
    });
    const titlesBy = (d: string) => earlier.filter((f) => f.decision === d).map((f) => f.title);
    const decided = {
      approved: titlesBy('APPROVED'),
      deferred: titlesBy('DEFERRED'),
      rejected: titlesBy('REJECTED'),
    };
    // The deepened finding itself is not a duplicate of its own follow-up.
    const known: DedupCandidate[] = earlier
      .filter((f) => f.id !== parent?.id)
      .map((f) => ({ ...f, sameRequest: false }));
    const reserve = reserveFor(maxCost);
    let cancelled = false;
    let proposalRecorded = false;

    for (const [index, task] of tasks.entries()) {
      const agent = agentByKey(task.agentKey)!;
      const skip = async (status: AgentTaskStatus, errorCode: string | null) =>
        db.agentTask.update({
          where: { id: task.id },
          data: { status, errorCode, finishedAt: new Date() },
        });
      if (cancelled || (await stopRequested())) {
        cancelled = true;
        await skip(AgentTaskStatus.CANCELLED, null);
        continue;
      }
      if (Date.now() >= deadlineAt) {
        await skip(AgentTaskStatus.SKIPPED, 'timeout');
        continue;
      }
      const perTask = (maxCost - usage.costUsd - reserve) / (tasks.length - index);
      if (perTask < MIN_TASK_BUDGET_USD) {
        await skip(AgentTaskStatus.SKIPPED, 'budget');
        continue;
      }

      await db.agentTask.update({
        where: { id: task.id },
        data: { status: AgentTaskStatus.RUNNING, startedAt: new Date() },
      });
      let taskFindings = 0;
      let toolSeq = 0;
      let taskProposal = false;
      const proposals: ProposalSink | undefined =
        agent.role === 'implementation-planner' && parent
          ? {
              submitted: () => taskProposal,
              submit: async (draft) => {
                await db.agentImplementationProposal.create({
                  data: {
                    requestId,
                    taskId: task.id,
                    findingId: parent.id,
                    summary: draft.summary,
                    plan: draft.plan as unknown as Prisma.InputJsonValue,
                  },
                });
                taskProposal = true;
                proposalRecorded = true;
              },
            }
          : undefined;
      const sink = {
        count: () => taskFindings,
        submit: async (draft: FindingDraft) => {
          const dup = findDuplicate(draft, known);
          if (dup) {
            // Seen again: the problem is still there (comparison between executions).
            if (!dup.sameRequest && dup.id)
              await db.agentFindingRecurrence.upsert({
                where: { requestId_findingId: { requestId, findingId: dup.id } },
                create: { requestId, taskId: task.id, findingId: dup.id },
                update: {},
              });
            throw new Error(duplicateMessage(dup));
          }
          const ref = `F${recorded.length + 1}`;
          await db.agentFinding.create({
            data: { ...draft, requestId, taskId: task.id, ref, agentKey: agent.key },
          });
          recorded.push({ ref, agentKey: agent.key, title: draft.title });
          known.push({
            ref,
            title: draft.title,
            files: draft.files,
            category: draft.category,
            decision: 'PENDING',
            sameRequest: true,
          });
          taskFindings++;
          return ref;
        },
      };

      let result: AgentRunResult;
      try {
        result = await runToolAgent({
          client,
          model,
          effort: agent.effort,
          system: systemPromptFor(agent),
          task: buildTaskMessage({
            objective: task.objective,
            prompt: req.prompt,
            recorded,
            decided,
            parent: parent ?? undefined,
          }),
          tools: buildTools(agent.tools, {
            repo,
            findings: sink,
            data: deps.data,
            requestId,
            proposals,
          }),
          maxTurns: req.maxTurnsPerTask,
          maxCostUsd: perTask,
          maxTokens: 8000,
          deadlineAt,
          requestTimeoutMs: deps.requestTimeoutMs,
          shouldStop: stopRequested,
          wrapUpReminder: WRAP_UP_REMINDER,
          signal: deps.signal,
          onToolCall: async (call) => {
            toolSeq++;
            await db.agentToolCall.create({
              data: {
                taskId: task.id,
                seq: toolSeq,
                tool: call.name,
                input: summarizeToolInput(call.name, call.input) as Prisma.InputJsonValue,
                ok: call.ok,
                outputChars: call.outputChars,
                durationMs: call.durationMs,
              },
            });
          },
        });
      } catch (err) {
        if (err instanceof Interrupted) throw err;
        // A tool or persistence problem inside the loop: this task fails, the request goes on.
        result = {
          stop: 'error',
          finalText: '',
          turns: 0,
          toolCalls: [],
          usage: { inputTokens: 0, outputTokens: 0 },
          costUsd: 0,
          error: err instanceof Error ? err.constructor.name : 'unknown',
        };
      }
      addUsage(result.usage.inputTokens, result.usage.outputTokens, result.costUsd);
      if (result.stop === 'cancelled') cancelled = true;

      const status: AgentTaskStatus =
        result.stop === 'cancelled'
          ? AgentTaskStatus.CANCELLED
          : result.stop === 'done' || taskFindings > 0 || taskProposal
            ? AgentTaskStatus.SUCCEEDED
            : AgentTaskStatus.FAILED;
      const errorCode =
        status !== AgentTaskStatus.FAILED
          ? null
          : result.stop === 'error'
            ? 'provider-error'
            : result.stop === 'refusal'
              ? 'refused'
              : result.stop;
      await db.agentTask.update({
        where: { id: task.id },
        data: {
          status,
          stopReason: result.stop,
          errorCode,
          summary: result.finalText.slice(0, 2000) || null,
          turns: result.turns,
          inputTokens: result.usage.inputTokens,
          outputTokens: result.usage.outputTokens,
          costUsd: new Prisma.Decimal(result.costUsd.toFixed(6)),
          finishedAt: new Date(),
        },
      });
      await persistUsage();
    }

    // ─────────────────────────────── consolidate ───────────────────────────────
    const findings: FindingForReport[] = (
      await db.agentFinding.findMany({ where: { requestId }, orderBy: { createdAt: 'asc' } })
    ).map((f) => ({
      ref: f.ref,
      agentKey: f.agentKey,
      title: f.title,
      category: f.category as AgentFindingCategory,
      severity: f.severity as AgentFindingSeverity,
      area: f.area,
      recommendation: f.recommendation,
    }));

    let report: AgentReport | null = null;
    if (findings.length) {
      if (!cancelled) await setStatus(AgentRequestStatus.CONSOLIDATING);
      if (cancelled)
        report = deterministicReport(
          findings,
          shuttingDown() ? 'API em desligamento' : 'solicitação cancelada',
        );
      else if (Date.now() >= deadlineAt) report = deterministicReport(findings, 'prazo esgotado');
      else if (maxCost - usage.costUsd < Math.min(reserve, 0.005))
        report = deterministicReport(findings, 'orçamento esgotado');
      else {
        const call = await structuredCall(client, {
          model,
          effort: 'low',
          timeoutMs: deps.requestTimeoutMs,
          signal: deps.signal,
          maxTokens: 6000,
          system: REPORT_SYSTEM_PROMPT,
          content: [{ type: 'text', text: reportUserMessage(findings) }],
          schema: reportSchema,
        });
        addUsage(
          call.usage.inputTokens,
          call.usage.outputTokens,
          requestCostUsd(model, call.usage.inputTokens, call.usage.outputTokens),
        );
        if (call.kind === 'ok') {
          const v = validateReport(call.output, findings);
          report = v.ok
            ? v.report
            : deterministicReport(
                findings,
                `plano do modelo rejeitado: ${v.reasons.slice(0, 5).join(', ')}`,
              );
        } else {
          report = deterministicReport(findings, `falha do provedor: ${call.code}`);
        }
      }
    }

    // ─────────────────────────────── outcome ───────────────────────────────
    const final = await db.agentTask.findMany({ where: { requestId } });
    // Finding known problems again is a result too (comparison between executions).
    const recurrences = await db.agentFindingRecurrence.count({ where: { requestId } });
    let status: AgentRequestStatus;
    let errorCode: string | null = null;
    if (shuttingDown()) {
      status = AgentRequestStatus.FAILED;
      errorCode = 'shutdown';
    } else if (cancelled || (await cancelRequested())) status = AgentRequestStatus.CANCELLED;
    else if (req.purpose === 'PROPOSAL' && !proposalRecorded) {
      status = AgentRequestStatus.FAILED;
      errorCode = final.every((t) => t.errorCode === 'provider-error' || t.errorCode === 'refused')
        ? 'provider-error'
        : 'no-proposal';
    } else if (req.purpose !== 'PROPOSAL' && findings.length === 0 && recurrences === 0) {
      status = AgentRequestStatus.FAILED;
      errorCode = final.every((t) => t.errorCode === 'provider-error' || t.errorCode === 'refused')
        ? 'provider-error'
        : final.some((t) => t.errorCode === 'timeout' || t.stopReason === 'timeout')
          ? 'timeout'
          : 'no-findings';
    } else
      status = final.every((t) => t.status === 'SUCCEEDED' && t.stopReason === 'done')
        ? AgentRequestStatus.SUCCEEDED
        : AgentRequestStatus.PARTIAL;
    await finish(deps, requestId, status, errorCode, usage, report, findings.length);
  } catch (err) {
    if (err instanceof Interrupted) return; // already finished elsewhere (lease expired)
    throw err;
  }
}

/** Final state + audit, in one transaction, only if the request is still active. */
export async function finish(
  deps: Pick<OrchestratorDeps, 'db'>,
  requestId: string,
  status: AgentRequestStatus,
  errorCode: string | null,
  usage: { inputTokens: number; outputTokens: number; costUsd: number },
  report: AgentReport | null = null,
  findings = 0,
): Promise<boolean> {
  return deps.db.$transaction(async (tx) => {
    const { count } = await tx.agentRequest.updateMany({
      where: { id: requestId, status: { in: [...ACTIVE] } },
      data: {
        status,
        errorCode: status === 'FAILED' ? (errorCode ?? 'internal-error') : null,
        report: report ? (report as unknown as Prisma.InputJsonValue) : Prisma.DbNull,
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        costUsd: new Prisma.Decimal(usage.costUsd.toFixed(6)),
        finishedAt: new Date(),
        leaseExpiresAt: null,
      },
    });
    if (count === 0) return false;
    // Tasks never started stay consistent with the final state.
    await tx.agentTask.updateMany({
      where: { requestId, status: { in: ['PENDING', 'RUNNING'] } },
      data: {
        status: status === 'CANCELLED' ? 'CANCELLED' : 'FAILED',
        errorCode: status === 'CANCELLED' ? null : (errorCode ?? 'internal-error'),
        finishedAt: new Date(),
      },
    });
    await tx.auditEvent.create({
      data: {
        actorId: null,
        action:
          status === 'FAILED'
            ? 'agent_ops.request_failed'
            : status === 'CANCELLED'
              ? 'agent_ops.request_cancelled'
              : 'agent_ops.request_completed',
        entityType: 'AgentRequest',
        entityId: requestId,
        after: {
          status,
          errorCode: status === 'FAILED' ? (errorCode ?? 'internal-error') : null,
          findings,
          reportSource: report?.source ?? null,
          inputTokens: usage.inputTokens,
          outputTokens: usage.outputTokens,
          costUsd: Number(usage.costUsd.toFixed(6)),
        },
      },
    });
    return true;
  });
}
