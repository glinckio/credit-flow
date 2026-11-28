import {
  AGENT_OPS_LIMITS,
  AgentFindingCategory,
  AgentFindingSeverity,
  type AgentToolView,
} from '@creditflow/shared';
import type { AgentTool } from '../../common/ai/tool-agent.js';
import type { RepositorySandbox } from '../../common/ai/repository-sandbox.js';

/**
 * Tool Registry (ADR-0013). Every tool an agent may receive is declared here,
 * with its access level. Phase 1 has NO tool that writes code, data or calls
 * the network: `read` tools see the repository sandbox (secrets, build output,
 * dependencies and runtime data are invisible), and the only `record` tool
 * stores a finding of the running task.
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
}

export interface ToolDefinition {
  name: string;
  access: 'read' | 'record';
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
];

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
  TOOL_REGISTRY.map(({ name, access, description }) => ({ name, access, description }));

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
    case 'submit_finding':
      return { title: s(i.title, 120), severity: s(i.severity, 20), category: s(i.category, 20) };
    default:
      return { unknownTool: true };
  }
}
