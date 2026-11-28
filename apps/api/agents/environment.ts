/**
 * Isolated environment for the role agents (ADR-0012): its own database
 * (`creditflow_agents`, derived from TEST_DATABASE_URL), its own document
 * storage and port, recreated on every run. Development data is never touched.
 *
 *   1. create the database if missing, apply migrations, empty every table
 *   2. run the synthetic seed (known test password)
 *   3. start the built API (dist/main.js) with the REAL AI provider
 */
import { type ChildProcess, execSync, spawn } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client.js';

export const API_DIR = resolve(import.meta.dirname, '..');
export const REPO_ROOT = resolve(API_DIR, '../..');
export const AGENTS_API_PORT = 3200;
export const AGENTS_API_URL = `http://localhost:${AGENTS_API_PORT}/api/v1`;
export const AGENTS_STORAGE_DIR = 'var/storage-agents';
export const AGENTS_OUTPUT_DIR = resolve(REPO_ROOT, 'var/agents');
/** Test-only password of the seeded users in the throwaway agents database. */
export const AGENTS_PASSWORD = 'agentes-senha-sintetica-123';

export const USERS = {
  admin: 'admin@creditflow.test',
  analyst: 'analista@creditflow.test',
  analyst2: 'analista2@creditflow.test',
  operator: 'operador@creditflow.test',
  decidingOperator: 'operador.decisor@creditflow.test',
} as const;

export function loadRootEnv(): void {
  const file = resolve(REPO_ROOT, '.env');
  if (existsSync(file)) process.loadEnvFile(file);
}

export function agentsDatabaseUrl(): string {
  const base = process.env.TEST_DATABASE_URL;
  if (!base) throw new Error('TEST_DATABASE_URL não definido (veja .env.example).');
  const url = new URL(base);
  url.pathname = '/creditflow_agents';
  return url.toString();
}

async function withPrisma<T>(url: string, fn: (p: PrismaClient) => Promise<T>): Promise<T> {
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  try {
    return await fn(prisma);
  } finally {
    await prisma.$disconnect();
  }
}

async function prepareDatabase(databaseUrl: string, env: NodeJS.ProcessEnv): Promise<void> {
  const admin = new URL(databaseUrl);
  admin.pathname = '/postgres';
  await withPrisma(admin.toString(), async (p) => {
    const rows = await p.$queryRaw<
      unknown[]
    >`SELECT 1 FROM pg_database WHERE datname = 'creditflow_agents'`;
    if (rows.length === 0) await p.$executeRawUnsafe('CREATE DATABASE "creditflow_agents"');
  });
  execSync('pnpm exec prisma migrate deploy', { cwd: API_DIR, env, stdio: 'pipe' });
  await withPrisma(databaseUrl, async (p) => {
    const tables = await p.$queryRaw<{ tablename: string }[]>`
      SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
    if (tables.length) {
      const list = tables.map((t) => `"public"."${t.tablename}"`).join(', ');
      await p.$executeRawUnsafe(`TRUNCATE TABLE ${list} RESTART IDENTITY CASCADE`);
    }
  });
  rmSync(resolve(REPO_ROOT, AGENTS_STORAGE_DIR), { recursive: true, force: true });
  execSync('pnpm exec tsx prisma/seed/index.ts', { cwd: API_DIR, env, stdio: 'pipe' });
}

export interface RunningApi {
  stop(): void;
}

/** Prepares the isolated database and starts the API with the real AI provider. */
export async function startIsolatedApi(): Promise<RunningApi> {
  const databaseUrl = agentsDatabaseUrl();
  if (new URL(databaseUrl).pathname !== '/creditflow_agents') {
    throw new Error('Banco inesperado para os agentes.');
  }
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    NODE_ENV: 'development',
    DATABASE_URL: databaseUrl,
    API_PORT: String(AGENTS_API_PORT),
    WEB_ORIGIN: 'http://localhost:5176',
    STORAGE_DIR: AGENTS_STORAGE_DIR,
    SEED_DEMO_PASSWORD: AGENTS_PASSWORD,
    LOG_LEVEL: 'warn',
    AI_PROVIDER: 'anthropic',
    AI_WORKER_POLL_MS: '500',
  };
  await prepareDatabase(databaseUrl, env);

  const api: ChildProcess = spawn(process.execPath, ['dist/main.js'], {
    cwd: API_DIR,
    env,
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  const stop = () => {
    if (!api.killed) api.kill();
  };
  process.on('exit', stop);

  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (api.exitCode !== null) throw new Error(`A API saiu com código ${api.exitCode}.`);
    try {
      if ((await fetch(`${AGENTS_API_URL}/health`)).ok) return { stop };
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  stop();
  throw new Error('A API não respondeu em 60 s.');
}
