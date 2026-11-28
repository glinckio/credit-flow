/**
 * Builder from the command line (ADR-0012), started by the /builder command.
 * Same agent and storage as the "Gerar insights" button: the insights appear
 * in the web app (Administração → Insights do Builder).
 *
 *   pnpm --filter @creditflow/api builder:run              # dry run: limits and cost ceiling only
 *   pnpm --filter @creditflow/api builder:run --confirm    # PAID run (real model), development database
 */
import { parseArgs } from 'node:util';
import Anthropic from '@anthropic-ai/sdk';
import { PrismaPg } from '@prisma/adapter-pg';
import { ALLOWED_AI_MODELS, BuilderTrigger } from '@creditflow/shared';
import { validateEnv } from '../src/config/env.js';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { REPO_ROOT } from '../src/infra/storage/storage.module.js';
import {
  BuilderBusyError,
  executeBuilderRun,
  queueBuilderRun,
} from '../src/modules/builder/builder-runner.js';
import { loadRootEnv } from './environment.js';

const { values } = parseArgs({
  args: process.argv.slice(2).filter((a) => a !== '--'),
  options: { confirm: { type: 'boolean', default: false } },
});

loadRootEnv();
const env = validateEnv(process.env);
const model = ALLOWED_AI_MODELS[0];
const sourceDir = env.BUILDER_SOURCE_DIR ?? REPO_ROOT;
console.log(
  `Builder · modelo ${model} · até ${env.BUILDER_MAX_TURNS} turnos · teto de custo US$ ${env.BUILDER_MAX_COST_USD.toFixed(2)} ` +
    `(o agente para antes de ultrapassar) · lê ${sourceDir} (sem .env, var/, node_modules, dist).`,
);
if (!values.confirm) {
  console.log('Simulação apenas. A rodada paga exige autorização e a flag --confirm.');
  process.exit(0);
}
if (!env.ANTHROPIC_API_KEY) {
  console.error('Defina ANTHROPIC_API_KEY no .env da raiz do projeto (nunca no Git).');
  process.exit(2);
}

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: env.DATABASE_URL }) });
try {
  let run;
  try {
    run = await queueBuilderRun(prisma, {
      trigger: BuilderTrigger.CLI,
      requestedById: null,
      model,
    });
  } catch (err) {
    if (err instanceof BuilderBusyError) {
      console.error(err.message);
      process.exit(1);
    }
    throw err;
  }
  console.log(`Execução ${run.id} iniciada...`);
  await executeBuilderRun(prisma, run.id, {
    client: new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, maxRetries: 1, timeout: 120_000 }),
    model,
    sourceDir,
    maxTurns: env.BUILDER_MAX_TURNS,
    maxCostUsd: env.BUILDER_MAX_COST_USD,
  });
  const done = await prisma.builderRun.findUniqueOrThrow({
    where: { id: run.id },
    include: { insights: true },
  });
  console.log(
    `\nStatus: ${done.status}${done.errorCode ? ` (${done.errorCode})` : ''} · ` +
      `${done.insights.length} insight(s) · US$ ${done.costUsd?.toFixed(4) ?? '0'} · ` +
      `tokens ${done.inputTokens}/${done.outputTokens}`,
  );
  if (done.summary) console.log(`\nResumo do agente:\n${done.summary}`);
  const rank = { HIGH: 0, MEDIUM: 1, LOW: 2 } as const;
  for (const i of [...done.insights].sort((a, b) => rank[a.priority] - rank[b.priority]))
    console.log(
      `\n[${i.priority}] [${i.category}] ${i.title} — ${i.area}\n  ${i.suggestion.slice(0, 300)}`,
    );
  console.log(
    '\nVeja e avalie os insights na web: Administração → Insights do Builder (/admin/insights).',
  );
  process.exitCode = done.status === 'SUCCEEDED' ? 0 : 1;
} finally {
  await prisma.$disconnect();
}
