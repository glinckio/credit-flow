import 'reflect-metadata';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module.js';
import type { Env } from './config/env.js';

/**
 * Background worker process (ADR-0013, Phase 2): the same code as the API,
 * without an HTTP server. Runs the AI analysis queue, the Agentic Operations
 * queue and the retention purge, so long model calls never share the event
 * loop with HTTP requests.
 *
 * Deployment: run the API with AI_WORKER_POLL_MS=0 and AGENT_OPS_WORKER_POLL_MS=0
 * and this process with the defaults. Several workers may run at once: jobs are
 * claimed with FOR UPDATE SKIP LOCKED and held by a renewed lease.
 */
async function bootstrap(): Promise<void> {
  const app = await NestFactory.createApplicationContext(AppModule, { bufferLogs: true });
  const logger = app.get(Logger);
  app.useLogger(logger);
  app.enableShutdownHooks();

  const config = app.get(ConfigService<Env, true>);
  const roles = {
    aiAnalysisQueue: config.get('AI_WORKER_POLL_MS', { infer: true }) > 0,
    agentOpsQueue:
      config.get('AGENT_OPS_ENABLED', { infer: true }) &&
      config.get('AGENT_OPS_WORKER_POLL_MS', { infer: true }) > 0,
    retentionPurge: config.get('AI_RETENTION_PURGE_ENABLED', { infer: true }),
  };
  if (!Object.values(roles).some(Boolean)) {
    logger.error('Worker has nothing to do: every queue and the purge are disabled', 'Worker');
    await app.close();
    process.exitCode = 1;
    return;
  }
  logger.log(`CreditFlow worker started (no HTTP server): ${JSON.stringify(roles)}`, 'Worker');
}

await bootstrap();
