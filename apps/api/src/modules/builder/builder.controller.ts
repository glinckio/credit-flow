import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiConflictResponse,
  ApiCookieAuth,
  ApiOkResponse,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiServiceUnavailableResponse,
  ApiTags,
} from '@nestjs/swagger';
import { InsightStatus, Permission } from '@creditflow/shared';
import { IsIn, IsOptional, IsUUID } from 'class-validator';
import { UuidParamPipe } from '../../common/uuid-param.pipe.js';
import { CurrentUser, RequirePermissions } from '../auth/access.decorators.js';
import type { AuthUser } from '../auth/auth-user.js';
import { SESSION_COOKIE } from '../auth/session.service.js';
import { BuilderService } from './builder.service.js';

const STATUSES = Object.values(InsightStatus);

export class ListInsightsQueryDto {
  @ApiPropertyOptional({ enum: STATUSES })
  @IsOptional()
  @IsIn(STATUSES, { message: 'status inválido' })
  status?: InsightStatus;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4', { message: 'runId inválido' })
  runId?: string;
}

export class ReviewInsightDto {
  @ApiProperty({ enum: STATUSES })
  @IsIn(STATUSES, { message: 'status deve ser NEW, ACCEPTED ou DISMISSED' })
  status!: InsightStatus;
}

@ApiTags('builder')
@ApiCookieAuth(SESSION_COOKIE)
@Controller('builder')
@RequirePermissions(Permission.BUILDER_MANAGE)
export class BuilderController {
  constructor(private readonly service: BuilderService) {}

  @Get('config')
  @ApiOperation({ summary: 'Disponibilidade, modelo e limite de custo do builder (admin)' })
  config() {
    return this.service.configView();
  }

  @Get('runs')
  @ApiOperation({ summary: 'Últimas execuções do builder (admin)' })
  runs() {
    return this.service.listRuns();
  }

  @Post('runs')
  @HttpCode(202)
  @ApiOperation({
    summary: 'Gerar insights: o agente lê o código do projeto e registra melhorias (admin)',
    description: 'Chama o modelo de IA (tem custo, limitado por BUILDER_MAX_COST_USD).',
  })
  @ApiAcceptedResponse({ description: 'Execução na fila.' })
  @ApiConflictResponse({ description: '`builder-in-progress`.' })
  @ApiServiceUnavailableResponse({ description: '`builder-unavailable`.' })
  start(@CurrentUser() actor: AuthUser) {
    return this.service.start(actor);
  }

  @Get('insights')
  @ApiOperation({ summary: 'Insights de melhoria, maior prioridade primeiro (admin)' })
  @ApiOkResponse({ description: 'Ver BuilderInsight em @creditflow/shared.' })
  insights(@Query() q: ListInsightsQueryDto) {
    return this.service.listInsights(q);
  }

  @Patch('insights/:id')
  @ApiOperation({ summary: 'Marcar insight como aceito, descartado ou novo (admin)' })
  review(
    @CurrentUser() actor: AuthUser,
    @Param('id', new UuidParamPipe('Insight')) id: string,
    @Body() dto: ReviewInsightDto,
  ) {
    return this.service.review(actor, id, dto.status);
  }
}
