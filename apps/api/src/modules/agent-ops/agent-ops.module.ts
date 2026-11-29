import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AiAnalysisModule } from '../ai-analysis/ai-analysis.module.js';
import { AgentDataService } from './agent-data.service.js';
import { AgentOpsController } from './agent-ops.controller.js';
import { AgentOpsService } from './agent-ops.service.js';
import {
  AGENT_OPS_CLIENT,
  AgentOpsSettings,
  IMPLEMENTATION_RUNTIME,
  agentOpsClientFactory,
  implementationRuntimeFactory,
} from './agent-ops.settings.js';
import { AgentOpsWorker } from './agent-ops.worker.js';

/**
 * Agentic Operations (ADR-0013): orchestrator, agent and tool registries,
 * runtime worker and admin API. Analysis only; nothing depends on it. Its only
 * domain dependency is AiMetricsService (aggregates, Phase 3): credit data,
 * documents and customers stay out of its reach.
 */
@Module({
  imports: [AiAnalysisModule],
  controllers: [AgentOpsController],
  providers: [
    AgentOpsService,
    AgentOpsSettings,
    AgentOpsWorker,
    AgentDataService,
    { provide: AGENT_OPS_CLIENT, inject: [ConfigService], useFactory: agentOpsClientFactory },
    {
      provide: IMPLEMENTATION_RUNTIME,
      inject: [ConfigService, AgentOpsSettings],
      useFactory: implementationRuntimeFactory,
    },
  ],
})
export class AgentOpsModule {}
