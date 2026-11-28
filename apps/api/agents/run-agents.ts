/**
 * Role agents test run (ADR-0012), started by the /init-agents-tests command.
 *
 *   pnpm --filter @creditflow/api agents:test                    # dry run: plan and cost estimate only
 *   pnpm --filter @creditflow/api agents:test --confirm          # PAID run (real model)
 *   ... --confirm --scenario divergencia-renda --max-usd 0.5
 *
 * One agent per role (operator, analyst, deciding operator, admin) drives the
 * product through its real API, in an isolated database, with the real AI
 * provider. Every paid run needs the product owner's authorization first.
 * Report: var/agents/reports/<timestamp>.md (+ .json). Exit 1 if any check fails.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import Anthropic from '@anthropic-ai/sdk';
import { ALLOWED_AI_MODELS, requestCostUsd } from '@creditflow/shared';
import { type AgentRunResult, runToolAgent } from '../src/common/ai/tool-agent.js';
import { CreditFlowApi } from './api-client.js';
import { AGENTS_OUTPUT_DIR, USERS, loadRootEnv, startIsolatedApi } from './environment.js';
import {
  type Check,
  type Context,
  ROLE_LABEL,
  SCENARIOS,
  type Sessions,
  permissionProbes,
  systemPrompt,
  toolsFor,
} from './scenarios.js';

const { values } = parseArgs({
  args: process.argv.slice(2).filter((a) => a !== '--'),
  options: {
    confirm: { type: 'boolean', default: false },
    scenario: { type: 'string' },
    'max-usd': { type: 'string', default: '1' },
    'max-turns': { type: 'string', default: '25' },
  },
});

const MODEL = ALLOWED_AI_MODELS[0];
const scenarios = SCENARIOS.filter((s) => !values.scenario || s.id === values.scenario);
if (!scenarios.length) {
  console.error(`Cenário desconhecido. Disponíveis: ${SCENARIOS.map((s) => s.id).join(', ')}`);
  process.exit(2);
}
const maxUsd = Number(values['max-usd']);
const maxTurns = Number(values['max-turns']);
if (!(maxUsd > 0 && maxUsd <= 5) || !(maxTurns > 0 && maxTurns <= 60)) {
  console.error('--max-usd deve estar entre 0 e 5; --max-turns entre 1 e 60.');
  process.exit(2);
}

// Estimate: per phase ~10 requests averaging ~7,000 input tokens (system,
// tools and a growing history) and ~400 output; plus ~1 AI analysis per
// submitted application (~US$ 0.004 each, measured in the B6 baseline).
const phases = scenarios.reduce((n, s) => n + s.phases.length, 0);
const typical = phases * 10 * requestCostUsd(MODEL, 7_000, 400) + scenarios.length * 2 * 0.004;
console.log(
  `Modelo ${MODEL} · ${scenarios.length} cenário(s) · ${phases} fases de agente · ` +
    `custo estimado ~US$ ${typical.toFixed(3)} (teto da rodada US$ ${maxUsd.toFixed(2)}).`,
);
for (const s of scenarios) {
  console.log(`- ${s.id}: ${s.title}`);
  for (const p of s.phases) console.log(`    ${ROLE_LABEL[p.actor]}: ${p.title}`);
}
if (!values.confirm) {
  console.log('Simulação apenas. A rodada paga exige autorização e a flag --confirm.');
  process.exit(0);
}

loadRootEnv();
if (!process.env.ANTHROPIC_API_KEY) {
  console.error('Defina ANTHROPIC_API_KEY no .env da raiz do projeto (nunca no Git).');
  process.exit(2);
}

console.log('\nPreparando banco isolado (creditflow_agents) e subindo a API na porta 3200...');
const api = await startIsolatedApi();
const client = new Anthropic({ maxRetries: 1, timeout: 120_000 });

interface PhaseResult {
  actor: string;
  title: string;
  task: string;
  result: AgentRunResult;
}
interface ScenarioResult {
  id: string;
  title: string;
  phases: PhaseResult[];
  checks: Check[];
}

const results: ScenarioResult[] = [];
let agentCost = 0;
let probes: Check[] | undefined;
try {
  const sessions: Sessions = {
    operator: await CreditFlowApi.signIn(USERS.operator),
    analyst: await CreditFlowApi.signIn(USERS.analyst),
    analyst2: await CreditFlowApi.signIn(USERS.analyst2),
    decidingOperator: await CreditFlowApi.signIn(USERS.decidingOperator),
    admin: await CreditFlowApi.signIn(USERS.admin),
  };

  for (const scenario of scenarios) {
    console.log(`\n=== ${scenario.id} ===`);
    const ctx: Context = { persona: scenario.persona };
    const out: ScenarioResult = { id: scenario.id, title: scenario.title, phases: [], checks: [] };
    results.push(out);
    for (const phase of scenario.phases) {
      const remaining = maxUsd - agentCost;
      if (remaining <= 0) {
        out.checks.push({
          name: `fase "${phase.title}"`,
          ok: false,
          detail: 'teto de custo atingido',
        });
        break;
      }
      const task = phase.task(ctx);
      console.log(`  ${ROLE_LABEL[phase.actor]}: ${phase.title}`);
      const result = await runToolAgent({
        client,
        model: MODEL,
        effort: 'low',
        system: systemPrompt(phase.actor),
        task,
        tools: toolsFor(phase.actor, sessions, scenario.persona),
        maxTurns,
        maxCostUsd: remaining,
        onToolCall: (c) =>
          console.log(`    ${c.ok ? '·' : '!'} ${c.name} → ${c.output.split('\n')[0]}`),
      });
      agentCost += result.costUsd;
      out.phases.push({ actor: ROLE_LABEL[phase.actor], title: phase.title, task, result });
      console.log(
        `    fim: ${result.stop} · ${result.turns} turnos · US$ ${result.costUsd.toFixed(4)}`,
      );
      await phase.after?.(ctx, sessions);
    }
    try {
      out.checks.push(...(await scenario.checks(ctx, sessions)));
    } catch (err) {
      out.checks.push({ name: 'verificações', ok: false, detail: String(err) });
    }
  }
  probes = await permissionProbes(sessions);

  // Cost of the AI analyses the product itself ran during the scenarios.
  const metrics = (await sessions.admin.get('/ai-metrics?days=1')).body as {
    cost?: { totalUsd: string };
    runs?: { total: number };
  };
  const productCost = Number(metrics.cost?.totalUsd ?? 0);
  await writeReport(results, probes, agentCost, productCost, metrics.runs?.total ?? 0);
} finally {
  api.stop();
}

const failed = [...results.flatMap((r) => r.checks), ...(probes ?? [])].filter((c) => !c.ok);
process.exit(failed.length ? 1 : 0);

async function writeReport(
  rs: ScenarioResult[],
  perms: Check[],
  agents: number,
  product: number,
  aiRuns: number,
) {
  const mark = (c: Check) => `| ${c.ok ? '✓' : '✗'} | ${c.name} | ${c.detail} |`;
  const lines = [
    '# Testes com agentes por papel',
    '',
    `- Modelo dos agentes: ${MODEL} · ambiente isolado (creditflow_agents) · dados sintéticos`,
    `- Custo dos agentes: US$ ${agents.toFixed(4)} · análises de IA do produto: ${aiRuns} execução(ões), US$ ${product.toFixed(4)}`,
    `- **Total estimado: US$ ${(agents + product).toFixed(4)}**`,
    '',
  ];
  for (const r of rs) {
    lines.push(`## ${r.id} — ${r.title}`, '', '| | Verificação | Detalhe |', '| --- | --- | --- |');
    lines.push(...r.checks.map(mark), '');
    for (const p of r.phases) {
      lines.push(
        `### ${p.actor}: ${p.title}`,
        '',
        `Tarefa: ${p.task}`,
        '',
        `Resultado: ${p.result.stop} · ${p.result.turns} turnos · ${p.result.toolCalls.length} chamadas · US$ ${p.result.costUsd.toFixed(4)}${p.result.error ? ` · erro ${p.result.error}` : ''}`,
        '',
        ...p.result.toolCalls.map(
          (c) => `- ${c.ok ? '' : '⚠ '}\`${c.name}\` → ${c.output.split('\n')[0]}`,
        ),
        '',
        'Relato do agente:',
        '',
        ...(p.result.finalText || '(sem texto)').split('\n').map((l) => `> ${l}`),
        '',
      );
    }
  }
  lines.push('## Permissões (verificação direta, sem modelo)', '', '| | Verificação | Detalhe |');
  lines.push('| --- | --- | --- |', ...perms.map(mark), '');

  const dir = join(AGENTS_OUTPUT_DIR, 'reports');
  await mkdir(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  await writeFile(join(dir, `${stamp}.md`), lines.join('\n'));
  await writeFile(
    join(dir, `${stamp}.json`),
    `${JSON.stringify({ model: MODEL, agentCostUsd: agents, productCostUsd: product, scenarios: rs, permissions: perms }, null, 2)}\n`,
  );
  console.log(`\n${lines.slice(0, 5).join('\n')}`);
  for (const r of rs)
    for (const c of r.checks) console.log(`${c.ok ? '✓' : '✗'} [${r.id}] ${c.name} — ${c.detail}`);
  for (const c of perms) console.log(`${c.ok ? '✓' : '✗'} [permissões] ${c.name} — ${c.detail}`);
  console.log(`\nRelatório: var/agents/reports/${stamp}.md`);
}
