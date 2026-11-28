import {
  AGENT_OPS_LIMITS,
  AgentFindingCategory,
  AgentFindingSeverity,
  RecommendationDecision,
  type AgentToolView,
} from '@creditflow/shared';
import type { AgentTool } from '../../common/ai/tool-agent.js';
import type { RepositorySandbox } from '../../common/ai/repository-sandbox.js';
import type { AgentDataSource } from './agent-data.service.js';
import { type ProposalSink, proposalInputSchema, validateProposal } from './proposal.js';

/**
 * Tool Registry (ADR-0013). Every tool an agent may receive is declared here,
 * with its access level and the class of data it returns. No tool writes code,
 * data or calls the network: `read` tools see the repository sandbox (secrets,
 * build output, dependencies and runtime data are invisible) or AGGREGATED
 * operational data (Phase 3); the only `record` tool stores a finding of the
 * running task. There is no "personal" data class: no tool may return it.
 */

export interface FindingDraft {
  title: string;
  category: AgentFindingCategory;
  severity: AgentFindingSeverity;
  area: string;
  description: string;
  evidence: string;
  recommendation: string;
  files: string[];
}

/** Where a task's findings go (persisted immediately by the orchestrator). */
export interface FindingSink {
  /** Returns the finding reference (F1, F2…). */
  submit(draft: FindingDraft): Promise<string>;
  /** Findings recorded by the current task. */
  count(): number;
}

export interface ToolContext {
  repo: RepositorySandbox;
  findings: FindingSink;
  data: AgentDataSource;
  /** The running request (excluded from "previous findings"). */
  requestId: string;
  /** Only for the implementation planner (Phase 5). */
  proposals?: ProposalSink;
}

/** code: repository files; aggregate: counts, rates, costs, versions, agent-written titles. */
export type DataClass = 'code' | 'aggregate';
export const ALLOWED_DATA_CLASSES: readonly DataClass[] = ['code', 'aggregate'];

export interface ToolDefinition {
  name: string;
  access: 'read' | 'record';
  dataClass: DataClass;
  description: string;
  build(ctx: ToolContext): AgentTool;
}

const enumOf = <T extends Record<string, string>>(e: T) => Object.values(e);

function text(v: unknown, min: number, max: number, field: string): string {
  const t = typeof v === 'string' ? v.trim() : '';
  if (t.length < min) throw new Error(`${field} precisa de ao menos ${min} caracteres concretos.`);
  return t.slice(0, max);
}

/** Validates a finding submitted by a model. Throws (→ error tool_result) when invalid. */
export async function validateFinding(
  input: Record<string, unknown>,
  repo: Pick<RepositorySandbox, 'exists'>,
): Promise<FindingDraft> {
  const L = AGENT_OPS_LIMITS;
  if (/^\s*(teste|test|exemplo|example)\b/i.test(String(input.title ?? '')))
    throw new Error('Não registre achados de teste ou de exemplo.');
  const category = String(input.category) as AgentFindingCategory;
  const severity = String(input.severity) as AgentFindingSeverity;
  if (!enumOf(AgentFindingCategory).includes(category)) throw new Error('category inválida.');
  if (!enumOf(AgentFindingSeverity).includes(severity)) throw new Error('severity inválida.');
  const files: string[] = [];
  for (const f of (Array.isArray(input.files) ? input.files : []).slice(0, L.findingFiles)) {
    const p = String(f)
      .replaceAll('\\', '/')
      .replace(/:\d+.*$/, '')
      .trim();
    if (p && !files.includes(p) && (await repo.exists(p))) files.push(p);
  }
  if (files.length === 0)
    throw new Error(
      'Cite ao menos um arquivo existente (caminho relativo à raiz) que sustente o achado.',
    );
  return {
    title: text(input.title, 10, L.findingTitle, 'title'),
    category,
    severity,
    area: text(input.area, 3, L.findingArea, 'area'),
    description: text(input.description, 40, L.findingText, 'description'),
    evidence: text(input.evidence, 20, L.findingText, 'evidence'),
    recommendation: text(input.recommendation, 40, L.findingText, 'recommendation'),
    files,
  };
}

const MAX_LINES_PER_READ = 400;

export const TOOL_REGISTRY: readonly ToolDefinition[] = [
  {
    name: 'list_dir',
    access: 'read',
    dataClass: 'code',
    description: 'Lista arquivos e pastas do repositório (somente leitura).',
    build: ({ repo }) => ({
      name: 'list_dir',
      description: 'Lista arquivos e pastas (pastas terminam com /). Caminho relativo à raiz.',
      input_schema: {
        type: 'object',
        properties: { path: { type: 'string' } },
        additionalProperties: false,
      },
      run: (i) => repo.list(String(i.path ?? '.')),
    }),
  },
  {
    name: 'read_file',
    access: 'read',
    dataClass: 'code',
    description: 'Lê um arquivo de texto do repositório com números de linha.',
    build: ({ repo }) => ({
      name: 'read_file',
      description: `Lê um arquivo de texto com números de linha (até ${MAX_LINES_PER_READ} linhas por chamada).`,
      input_schema: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          startLine: { type: 'integer' },
          endLine: { type: 'integer' },
        },
        required: ['path'],
        additionalProperties: false,
      },
      run: (i) =>
        repo.read(
          String(i.path),
          typeof i.startLine === 'number' ? i.startLine : 1,
          typeof i.endLine === 'number' ? i.endLine : undefined,
        ),
    }),
  },
  {
    name: 'search_text',
    access: 'read',
    dataClass: 'code',
    description: 'Busca literal (sem expressão regular) nos arquivos de texto do repositório.',
    build: ({ repo }) => ({
      name: 'search_text',
      description:
        'Busca um texto LITERAL (sem expressão regular, sem diferenciar maiúsculas) nos arquivos de texto; até 80 resultados "arquivo:linha: trecho".',
      input_schema: {
        type: 'object',
        properties: { query: { type: 'string' }, path: { type: 'string' } },
        required: ['query'],
        additionalProperties: false,
      },
      run: (i) => repo.searchText(String(i.query ?? ''), String(i.path ?? '.')),
    }),
  },
  {
    name: 'submit_finding',
    access: 'record',
    dataClass: 'code',
    description: 'Registra um achado (recomendação) da tarefa atual para revisão humana.',
    build: ({ repo, findings }) => ({
      name: 'submit_finding',
      description:
        'Registra um achado com evidência. Será revisado por um humano; registrar não implementa nada.',
      input_schema: {
        type: 'object',
        properties: {
          title: {
            type: 'string',
            description: `até ${AGENT_OPS_LIMITS.findingTitle} caracteres`,
          },
          category: { type: 'string', enum: enumOf(AgentFindingCategory) },
          severity: { type: 'string', enum: enumOf(AgentFindingSeverity) },
          area: { type: 'string', description: 'parte do sistema, ex.: "Autenticação"' },
          description: { type: 'string', description: 'o que acontece hoje' },
          evidence: {
            type: 'string',
            description: 'o que você leu que comprova: arquivo, linha e trecho',
          },
          recommendation: { type: 'string', description: 'o que fazer, concretamente' },
          files: { type: 'array', items: { type: 'string' }, description: 'caminhos relativos' },
        },
        required: [
          'title',
          'category',
          'severity',
          'area',
          'description',
          'evidence',
          'recommendation',
          'files',
        ],
        additionalProperties: false,
      },
      run: async (i) => {
        if (findings.count() >= AGENT_OPS_LIMITS.findingsPerTask)
          throw new Error('Limite de achados desta tarefa atingido; finalize com o resumo.');
        const ref = await findings.submit(await validateFinding(i, repo));
        return `Achado ${ref} registrado.`;
      },
    }),
  },
  {
    name: 'submit_proposal',
    access: 'record',
    dataClass: 'code',
    description: 'Registra a proposta de implementação (somente texto; nada é executado).',
    build: ({ repo, proposals }) => ({
      name: 'submit_proposal',
      description:
        'Registra UMA proposta de implementação para o achado aprovado: resumo, arquivos (existentes ou novos), passos, testes, riscos, rollback e esforço. É só texto para revisão humana; nada é alterado no código.',
      input_schema: proposalInputSchema as unknown as AgentTool['input_schema'],
      run: async (i) => {
        if (!proposals) throw new Error('Esta tarefa não registra propostas.');
        if (proposals.submitted())
          throw new Error('A proposta já foi registrada; finalize com o resumo.');
        await proposals.submit(await validateProposal(i, repo));
        return 'Proposta registrada. Finalize com um resumo curto.';
      },
    }),
  },
  {
    name: 'get_ai_metrics',
    access: 'read',
    dataClass: 'aggregate',
    description:
      'Métricas agregadas da análise de IA (execuções, custo, latência, falhas, feedback).',
    build: ({ data }) => ({
      name: 'get_ai_metrics',
      description:
        'Métricas AGREGADAS da análise de IA de crédito na janela: execuções por status, custo, latência, documentos por status, alertas de injeção, achados por tipo, narrativa, taxa de correção dos analistas por assunto e versões. Sem conteúdo de documentos ou de clientes.',
      input_schema: {
        type: 'object',
        properties: {
          days: { type: 'integer', description: 'janela em dias (1 a 90; padrão 30)' },
        },
        additionalProperties: false,
      },
      run: async (i) => JSON.stringify(await data.aiMetrics(clampDays(i.days))),
    }),
  },
  {
    name: 'get_agent_ops_stats',
    access: 'read',
    dataClass: 'aggregate',
    description: 'Estatísticas do próprio Agentic Operations (tarefas, paradas, custo, decisões).',
    build: ({ data }) => ({
      name: 'get_agent_ops_stats',
      description:
        'Estatísticas AGREGADAS do Agentic Operations na janela: solicitações por status e custo; por agente, tarefas, status, motivos de parada, turnos médios, custo e achados; achados por decisão humana.',
      input_schema: {
        type: 'object',
        properties: {
          days: { type: 'integer', description: 'janela em dias (1 a 90; padrão 30)' },
        },
        additionalProperties: false,
      },
      run: async (i) => JSON.stringify(await data.agentOpsStats(clampDays(i.days))),
    }),
  },
  {
    name: 'get_previous_findings',
    access: 'read',
    dataClass: 'aggregate',
    description: 'Achados de análises anteriores com a decisão humana (para não repetir).',
    build: ({ data, requestId }) => ({
      name: 'get_previous_findings',
      description:
        'Achados de análises ANTERIORES (título, severidade, categoria, arquivos e decisão humana: PENDING, APPROVED, REJECTED, DEFERRED). Use para não repetir o que já foi registrado e para respeitar o que foi rejeitado. Até 100, mais recentes primeiro.',
      input_schema: {
        type: 'object',
        properties: {
          decision: { type: 'string', enum: enumOf(RecommendationDecision) },
          category: { type: 'string', enum: enumOf(AgentFindingCategory) },
          limit: { type: 'integer' },
        },
        additionalProperties: false,
      },
      run: async (i) => {
        const decision = typeof i.decision === 'string' ? i.decision : undefined;
        const category = typeof i.category === 'string' ? i.category : undefined;
        if (decision && !enumOf(RecommendationDecision).includes(decision as never))
          throw new Error('decision inválida.');
        if (category && !enumOf(AgentFindingCategory).includes(category as never))
          throw new Error('category inválida.');
        const rows = await data.previousFindings({
          decision,
          category,
          excludeRequestId: requestId,
          limit: typeof i.limit === 'number' ? i.limit : undefined,
        });
        return rows.length ? JSON.stringify(rows) : 'Nenhum achado anterior.';
      },
    }),
  },
  {
    name: 'get_role_agent_report',
    access: 'read',
    dataClass: 'aggregate',
    description: 'Resumo do último teste de fluxos pelos agentes por papel (verificações e custo).',
    build: ({ data }) => ({
      name: 'get_role_agent_report',
      description:
        'Resumo do último relatório dos agentes por papel (testes de fluxo de ponta a ponta em banco isolado): cenários, nome de cada verificação com sucesso/falha, sondas de permissão e custo.',
      input_schema: { type: 'object', properties: {}, additionalProperties: false },
      run: async () => {
        const r = await data.latestRoleAgentReport();
        return r ? JSON.stringify(r) : 'Nenhum relatório dos agentes por papel disponível.';
      },
    }),
  },
];

/** Aggregation window: 1–90 days, default 30. */
const clampDays = (v: unknown) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(90, Math.max(1, Math.floor(v))) : 30;

const BY_NAME = new Map(TOOL_REGISTRY.map((t) => [t.name, t]));

export function toolDefinition(name: string): ToolDefinition | undefined {
  return BY_NAME.get(name);
}

/** Builds exactly the tools listed (unknown names throw: a registry bug, caught by tests). */
export function buildTools(names: readonly string[], ctx: ToolContext): AgentTool[] {
  return names.map((n) => {
    const def = BY_NAME.get(n);
    if (!def) throw new Error(`Ferramenta não registrada: ${n}`);
    return def.build(ctx);
  });
}

export const toolViews = (): AgentToolView[] =>
  TOOL_REGISTRY.map(({ name, access, dataClass, description }) => ({
    name,
    access,
    dataClass,
    description,
  }));

/** Summary of a tool input for the persisted trace: short strings only, never file contents. */
export function summarizeToolInput(tool: string, input: unknown): Record<string, unknown> {
  const i = (input ?? {}) as Record<string, unknown>;
  const s = (v: unknown, max = 200) => (typeof v === 'string' ? v.slice(0, max) : undefined);
  switch (tool) {
    case 'list_dir':
      return { path: s(i.path) ?? '.' };
    case 'read_file':
      return { path: s(i.path), startLine: i.startLine ?? null, endLine: i.endLine ?? null };
    case 'search_text':
      return { query: s(i.query, 100), path: s(i.path) ?? '.' };
    case 'get_ai_metrics':
    case 'get_agent_ops_stats':
      return { days: typeof i.days === 'number' ? i.days : null };
    case 'get_previous_findings':
      return { decision: s(i.decision, 20) ?? null, category: s(i.category, 20) ?? null };
    case 'get_role_agent_report':
      return {};
    case 'submit_proposal':
      return {
        files: Array.isArray(i.files) ? i.files.length : 0,
        effort: s(i.effort, 2) ?? null,
      };
    case 'submit_finding':
      return { title: s(i.title, 120), severity: s(i.severity, 20), category: s(i.category, 20) };
    default:
      return { unknownTool: true };
  }
}
