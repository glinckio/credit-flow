import { existsSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import { ALLOWED_AI_MODELS } from '@creditflow/shared';
import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../../config/env.js';
import { REPO_ROOT } from '../../infra/storage/storage.module.js';
import { SdkImplementationAgent } from './implementation/agent.js';
import type { ImplementationRuntime } from './implementation/executor.js';
import { DockerSandbox } from './implementation/sandbox.js';
import { GitWorkspace } from './implementation/workspace.js';

/** Model client of Agentic Operations; null without ANTHROPIC_API_KEY. Tests inject a scripted fake. */
export type AgentOpsClient = Pick<Anthropic, 'messages'> | null;
export const AGENT_OPS_CLIENT = Symbol('AGENT_OPS_CLIENT');

export function agentOpsClientFactory(config: ConfigService<Env, true>): AgentOpsClient {
  const apiKey = config.get('ANTHROPIC_API_KEY', { infer: true });
  return apiKey ? new Anthropic({ apiKey, maxRetries: 1, timeout: 120_000 }) : null;
}

/** Phase 6 runtime (Docker sandbox, Agent SDK, git workspace); null without API key. Tests inject fakes. */
export const IMPLEMENTATION_RUNTIME = Symbol('IMPLEMENTATION_RUNTIME');
export function implementationRuntimeFactory(
  config: ConfigService<Env, true>,
  settings: AgentOpsSettings,
): ImplementationRuntime | null {
  const apiKey = config.get('ANTHROPIC_API_KEY', { infer: true });
  if (!apiKey) return null;
  return {
    sandbox: new DockerSandbox(settings.sourceDir()),
    agent: new SdkImplementationAgent(apiKey),
    workspace: (root) => new GitWorkspace(root),
  };
}

export interface AgentOpsLimits {
  model: string;
  maxCostUsd: number;
  dailyBudgetUsd: number;
  maxTasks: number;
  maxTurnsPerTask: number;
  timeoutMs: number;
}

/** Availability and limits of Agentic Operations, from the validated environment. */
@Injectable()
export class AgentOpsSettings {
  constructor(
    private readonly config: ConfigService<Env, true>,
    @Inject(AGENT_OPS_CLIENT) private readonly client: AgentOpsClient,
  ) {}

  /** AGENT_OPS_SOURCE_DIR (alias BUILDER_SOURCE_DIR); default: this repository. */
  sourceDir(): string {
    const dir = this.config.get('AGENT_OPS_SOURCE_DIR', { infer: true });
    return dir ? (isAbsolute(dir) ? resolve(dir) : resolve(REPO_ROOT, dir)) : REPO_ROOT;
  }

  view(): { available: boolean; reason: string | null } {
    const reason = !this.config.get('AGENT_OPS_ENABLED', { infer: true })
      ? 'Agentic Operations está desligado neste ambiente (AGENT_OPS_ENABLED).'
      : !this.client
        ? 'Defina ANTHROPIC_API_KEY no ambiente da API.'
        : !existsSync(join(this.sourceDir(), 'package.json'))
          ? 'O código-fonte do projeto não está disponível neste servidor (AGENT_OPS_SOURCE_DIR).'
          : null;
    return { available: reason === null, reason };
  }

  limits(): AgentOpsLimits {
    const get = <K extends keyof Env>(k: K) => this.config.get(k, { infer: true }) as Env[K];
    return {
      model: ALLOWED_AI_MODELS[0],
      maxCostUsd: get('AGENT_OPS_MAX_COST_USD'),
      dailyBudgetUsd: get('AGENT_OPS_DAILY_BUDGET_USD'),
      maxTasks: get('AGENT_OPS_MAX_TASKS'),
      maxTurnsPerTask: get('AGENT_OPS_MAX_TURNS_PER_TASK'),
      timeoutMs: get('AGENT_OPS_TIMEOUT_MS'),
    };
  }
}
