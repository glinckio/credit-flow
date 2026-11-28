import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AgentOpsController } from './agent-ops.controller.js';
import { AgentOpsService } from './agent-ops.service.js';
import { AGENT_OPS_CLIENT, AgentOpsSettings, agentOpsClientFactory } from './agent-ops.settings.js';
import { AgentOpsWorker } from './agent-ops.worker.js';

/**
 * Agentic Operations (ADR-0013): orchestrator, agent and tool registries,
 * runtime worker and admin API. Analysis only; nothing depends on it, and it
 * depends on no domain module (credit data is out of its reach).
 */
@Module({
  controllers: [AgentOpsController],
  providers: [
    AgentOpsService,
    AgentOpsSettings,
    AgentOpsWorker,
    { provide: AGENT_OPS_CLIENT, inject: [ConfigService], useFactory: agentOpsClientFactory },
  ],
})
export class AgentOpsModule {}
