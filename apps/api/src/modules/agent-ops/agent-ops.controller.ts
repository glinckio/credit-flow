import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiConflictResponse,
  ApiCookieAuth,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiServiceUnavailableResponse,
  ApiTags,
} from '@nestjs/swagger';
import {
  AGENT_FOLLOW_UP_QUESTION_MAX,
  AGENT_OPS_LIMITS,
  AgentFindingSeverity,
  ImplementationProposalStatus,
  PROPOSAL_LIMITS,
  Permission,
  RecommendationDecision,
} from '@creditflow/shared';
import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import { UuidParamPipe } from '../../common/uuid-param.pipe.js';
import { CurrentUser, RequirePermissions } from '../auth/access.decorators.js';
import type { AuthUser } from '../auth/auth-user.js';
import { SESSION_COOKIE } from '../auth/session.service.js';
import { agentViews } from './agent-registry.js';
import { AgentOpsService } from './agent-ops.service.js';
import { toolViews } from './tool-registry.js';

const DECISIONS = Object.values(RecommendationDecision);
const SEVERITIES = Object.values(AgentFindingSeverity);

export class CreateAgentRequestDto {
  @ApiProperty({
    description:
      'Pedido em linguagem natural, sobre o PROJETO (nunca sobre clientes). Sem CPF/CNPJ, e-mails ou números longos.',
    example:
      'Analise o projeto, identifique oportunidades de melhoria na arquitetura, segurança e performance, investigue os problemas encontrados e apresente um plano priorizado.',
  })
  @IsString({ message: 'prompt deve ser texto' })
  // Exact limits are checked (with friendly messages) by screenAgentRequestText.
  @MaxLength(AGENT_OPS_LIMITS.promptMax * 2, { message: 'prompt longo demais' })
  prompt!: string;
}

export class DecideFindingDto {
  @ApiProperty({ enum: DECISIONS, description: 'Aprovar NÃO autoriza implementação.' })
  @IsIn(DECISIONS, { message: 'decision deve ser PENDING, APPROVED, REJECTED ou DEFERRED' })
  decision!: RecommendationDecision;

  @ApiPropertyOptional({ maxLength: AGENT_OPS_LIMITS.decisionNote })
  @IsOptional()
  @IsString()
  @MaxLength(AGENT_OPS_LIMITS.decisionNote, {
    message: `note aceita até ${AGENT_OPS_LIMITS.decisionNote} caracteres`,
  })
  note?: string;
}

export class InvestigateFindingDto {
  @ApiPropertyOptional({
    maxLength: AGENT_FOLLOW_UP_QUESTION_MAX,
    description: 'Pergunta opcional para orientar o aprofundamento (sem dados de clientes).',
  })
  @IsOptional()
  @IsString()
  @MaxLength(AGENT_FOLLOW_UP_QUESTION_MAX, {
    message: `question aceita até ${AGENT_FOLLOW_UP_QUESTION_MAX} caracteres`,
  })
  question?: string;
}

const PROPOSAL_STATUSES = Object.values(ImplementationProposalStatus);

export class DecideProposalDto {
  @ApiProperty({
    enum: PROPOSAL_STATUSES,
    description:
      'AUTHORIZED = implementação autorizada (não executa nada; não autoriza merge nem deploy).',
  })
  @IsIn(PROPOSAL_STATUSES, { message: 'status deve ser PROPOSED, AUTHORIZED ou DECLINED' })
  status!: ImplementationProposalStatus;

  @ApiPropertyOptional({ maxLength: PROPOSAL_LIMITS.note })
  @IsOptional()
  @IsString()
  @MaxLength(PROPOSAL_LIMITS.note, {
    message: `note aceita até ${PROPOSAL_LIMITS.note} caracteres`,
  })
  note?: string;
}

export class ListFindingsQueryDto {
  @ApiPropertyOptional({ enum: DECISIONS })
  @IsOptional()
  @IsIn(DECISIONS, { message: 'decision inválida' })
  decision?: RecommendationDecision;

  @ApiPropertyOptional({ enum: SEVERITIES })
  @IsOptional()
  @IsIn(SEVERITIES, { message: 'severity inválida' })
  severity?: AgentFindingSeverity;
}

/**
 * Agentic Operations (ADR-0013): admin area to ask the orchestrator for an
 * analysis of the project, follow executions and decide on recommendations.
 * Analysis only: nothing here changes code, data or credit decisions.
 */
@ApiTags('agent-ops')
@ApiCookieAuth(SESSION_COOKIE)
@Controller('agent-ops')
export class AgentOpsController {
  constructor(private readonly service: AgentOpsService) {}

  @Get('config')
  @RequirePermissions(Permission.AGENT_OPS_READ)
  @ApiOperation({ summary: 'Disponibilidade, modelo, limites e gasto do dia (admin)' })
  config() {
    return this.service.configView();
  }

  @Get('overview')
  @RequirePermissions(Permission.AGENT_OPS_READ)
  @ApiOperation({ summary: 'Visão geral: execuções, custos, duração e recomendações (admin)' })
  overview() {
    return this.service.overview();
  }

  @Get('agents')
  @RequirePermissions(Permission.AGENT_OPS_READ)
  @ApiOperation({ summary: 'Catálogo de agentes especialistas (Agent Registry)' })
  agents() {
    return agentViews();
  }

  @Get('tools')
  @RequirePermissions(Permission.AGENT_OPS_READ)
  @ApiOperation({ summary: 'Ferramentas disponíveis aos agentes (Tool Registry)' })
  tools() {
    return toolViews();
  }

  @Get('requests')
  @RequirePermissions(Permission.AGENT_OPS_READ)
  @ApiOperation({ summary: 'Últimas solicitações (histórico)' })
  list() {
    return this.service.list();
  }

  @Post('requests')
  @HttpCode(202)
  @RequirePermissions(Permission.AGENT_OPS_REQUEST)
  @ApiOperation({
    summary: 'Nova solicitação de análise (admin)',
    description:
      'Enfileira a solicitação; o worker executa o orquestrador fora da requisição. Tem custo (modelo de IA), limitado por AGENT_OPS_MAX_COST_USD e pelo teto diário.',
  })
  @ApiAcceptedResponse({ description: 'Solicitação na fila.' })
  @ApiConflictResponse({ description: '`agent-request-in-progress` ou `agent-ops-daily-budget`.' })
  @ApiServiceUnavailableResponse({ description: '`agent-ops-unavailable`.' })
  create(@CurrentUser() actor: AuthUser, @Body() dto: CreateAgentRequestDto) {
    return this.service.create(actor, dto.prompt);
  }

  @Get('requests/:id')
  @RequirePermissions(Permission.AGENT_OPS_READ)
  @ApiOperation({ summary: 'Detalhe: plano, tarefas, trace de ferramentas, achados e relatório' })
  get(@Param('id', new UuidParamPipe('Solicitação')) id: string) {
    return this.service.get(id);
  }

  @Post('requests/:id/cancel')
  @HttpCode(200)
  @RequirePermissions(Permission.AGENT_OPS_REQUEST)
  @ApiOperation({ summary: 'Cancelar (cooperativo: para antes da próxima chamada ao modelo)' })
  cancel(
    @CurrentUser() actor: AuthUser,
    @Param('id', new UuidParamPipe('Solicitação')) id: string,
  ) {
    return this.service.cancel(actor, id);
  }

  @Get('findings')
  @RequirePermissions(Permission.AGENT_OPS_READ)
  @ApiOperation({ summary: 'Recomendações de todas as solicitações, mais severas primeiro' })
  findings(@Query() q: ListFindingsQueryDto) {
    return this.service.listFindings(q);
  }

  @Post('findings/:id/investigate')
  @HttpCode(202)
  @RequirePermissions(Permission.AGENT_OPS_REQUEST)
  @ApiOperation({
    summary: 'Investigar mais: nova solicitação que aprofunda este achado (tem custo)',
    description:
      'Um especialista (o que registrou o achado) confirma ou refuta, delimita o impacto e detalha a correção. Mesmos limites de qualquer solicitação.',
  })
  @ApiAcceptedResponse({ description: 'Solicitação na fila.' })
  @ApiConflictResponse({ description: '`agent-request-in-progress` ou `agent-ops-daily-budget`.' })
  investigate(
    @CurrentUser() actor: AuthUser,
    @Param('id', new UuidParamPipe('Recomendação')) id: string,
    @Body() dto: InvestigateFindingDto,
  ) {
    return this.service.investigate(actor, id, dto.question);
  }

  @Post('findings/:id/propose')
  @HttpCode(202)
  @RequirePermissions(Permission.AGENT_OPS_REQUEST)
  @ApiOperation({
    summary: 'Gerar proposta de implementação para uma recomendação APROVADA (tem custo)',
    description:
      'O planejador de implementação lê o código e escreve arquivos, passos, testes, riscos e rollback. Somente texto; nada é alterado.',
  })
  @ApiAcceptedResponse({ description: 'Solicitação na fila.' })
  @ApiConflictResponse({
    description:
      '`finding-not-approved`, `proposal-exists`, `agent-request-in-progress` ou `agent-ops-daily-budget`.',
  })
  propose(
    @CurrentUser() actor: AuthUser,
    @Param('id', new UuidParamPipe('Recomendação')) id: string,
  ) {
    return this.service.propose(actor, id);
  }

  @Get('implementation/availability')
  @RequirePermissions(Permission.AGENT_OPS_READ)
  @ApiOperation({
    summary: 'Se a implementação pode rodar aqui (chave, Docker, imagem do sandbox)',
  })
  implementationAvailability() {
    return this.service.implementationAvailability();
  }

  @Post('proposals/:id/implement')
  @HttpCode(202)
  @RequirePermissions(Permission.AGENT_OPS_EXECUTE_IMPLEMENTATION)
  @ApiOperation({
    summary: 'Implementar uma proposta AUTORIZADA num branch local (tem custo)',
    description:
      'O agente edita uma cópia isolada (git worktree); typecheck, lint, testes unitários e formatação rodam num container Docker sem rede; o resultado é um commit num branch LOCAL. Nunca faz push, merge ou deploy. Quem aprovou a recomendação não pode iniciar.',
  })
  @ApiAcceptedResponse({ description: 'Solicitação na fila.' })
  @ApiConflictResponse({
    description:
      '`proposal-not-authorized`, `finding-not-approved`, `implementation-in-progress`, `agent-request-in-progress` ou `agent-ops-daily-budget`.',
  })
  @ApiServiceUnavailableResponse({ description: '`implementation-unavailable`.' })
  implement(
    @CurrentUser() actor: AuthUser,
    @Param('id', new UuidParamPipe('Proposta')) id: string,
  ) {
    return this.service.implement(actor, id);
  }

  @Patch('proposals/:id')
  @RequirePermissions(Permission.AGENT_OPS_AUTHORIZE_IMPLEMENTATION)
  @ApiOperation({
    summary: 'Autorizar ou recusar a implementação de uma proposta (ou reabrir)',
    description:
      'Degrau separado de aprovar a recomendação. Não executa nada (a execução em ambiente isolado é uma fase futura) e nunca autoriza merge ou deploy.',
  })
  @ApiConflictResponse({ description: '`finding-not-approved`.' })
  decideProposal(
    @CurrentUser() actor: AuthUser,
    @Param('id', new UuidParamPipe('Proposta')) id: string,
    @Body() dto: DecideProposalDto,
  ) {
    return this.service.decideProposal(actor, id, dto.status, dto.note);
  }

  @Patch('findings/:id')
  @RequirePermissions(Permission.AGENT_OPS_REVIEW)
  @ApiOperation({
    summary: 'Aprovar, rejeitar, adiar ou reabrir uma recomendação',
    description: 'Aprovar registra concordância com a recomendação; NÃO autoriza implementação.',
  })
  decide(
    @CurrentUser() actor: AuthUser,
    @Param('id', new UuidParamPipe('Recomendação')) id: string,
    @Body() dto: DecideFindingDto,
  ) {
    return this.service.decide(actor, id, dto.decision, dto.note);
  }
}
