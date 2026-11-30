import { dirname } from 'node:path/posix';
import { type ImplementationPlan, PROPOSAL_LIMITS, type PlanEffort } from '@creditflow/shared';
import type { RepositorySandbox } from '../../common/ai/repository-sandbox.js';

/**
 * Implementation proposals (ADR-0013, Phase 5): TEXT ONLY. The planner reads the
 * code and describes the change; nothing is written, executed, branched or
 * merged. Validation keeps the proposal concrete and inside the repository.
 */

export interface ProposalDraft {
  summary: string;
  plan: ImplementationPlan;
}

/** Where the planner's proposal goes (persisted immediately by the orchestrator). */
export interface ProposalSink {
  submit(draft: ProposalDraft): Promise<void>;
  submitted(): boolean;
}

/** Proposals must never suggest automating what is reserved to humans. */
const FORBIDDEN =
  /\b(aprova\w*|reprova\w*)\s+(o\s+)?(cr[eé]dito\s+)?automaticamente\b|\b(merge|deploy)\s+autom[aá]tic|\bdesativ\w+\s+(a\s+)?(auditoria|autentica[cç][aã]o|csrf)\b/i;
const SECRET_PATH = /(^|\/)\.env(?!\.example$)|\.(pem|key|p12|pfx)$|secret/i;

const text = (v: unknown, min: number, field: string, max: number = PROPOSAL_LIMITS.text) => {
  const t = typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '';
  if (t.length < min) throw new Error(`${field} precisa de ao menos ${min} caracteres concretos.`);
  if (FORBIDDEN.test(t))
    throw new Error(
      `${field}: a proposta não pode automatizar decisão de crédito, merge, deploy nem desligar controles.`,
    );
  return t.slice(0, max);
};
const list = (v: unknown, min: number, max: number, field: string, itemMin = 10) => {
  const items = Array.isArray(v) ? v : [];
  if (items.length < min) throw new Error(`${field}: informe ao menos ${min} item(ns).`);
  return items.slice(0, max).map((x, i) => text(x, itemMin, `${field}[${i + 1}]`));
};

export async function validateProposal(
  input: Record<string, unknown>,
  repo: Pick<RepositorySandbox, 'exists'>,
): Promise<ProposalDraft> {
  const rawFiles = Array.isArray(input.files) ? input.files : [];
  if (rawFiles.length === 0) throw new Error('files: informe os arquivos que mudam.');
  const files: ImplementationPlan['files'] = [];
  for (const f of rawFiles.slice(0, PROPOSAL_LIMITS.maxFiles)) {
    const r = (f ?? {}) as Record<string, unknown>;
    const path = String(r.path ?? '')
      .replaceAll('\\', '/')
      .replace(/^\.\//, '')
      .trim();
    const isNew = r.isNew === true;
    if (!path || path.includes('..') || path.startsWith('/'))
      throw new Error(`files: caminho inválido "${path}".`);
    if (SECRET_PATH.test(path))
      throw new Error(`files: "${path}" não pode ser alterado por proposta.`);
    const ok = isNew ? await repo.exists(dirname(path) || '.') : await repo.exists(path);
    if (!ok)
      throw new Error(
        isNew
          ? `files: a pasta de "${path}" não existe no repositório.`
          : `files: "${path}" não existe (marque isNew para arquivos novos).`,
      );
    files.push({ path, change: text(r.change, 10, `files.${path}`), isNew });
  }
  const effort = String(input.effort) as PlanEffort;
  if (!['S', 'M', 'L'].includes(effort)) throw new Error('effort deve ser S, M ou L.');
  return {
    summary: text(input.summary, PROPOSAL_LIMITS.summaryMin, 'summary'),
    plan: {
      files,
      steps: list(input.steps, 2, PROPOSAL_LIMITS.maxSteps, 'steps'),
      tests: list(input.tests, 1, PROPOSAL_LIMITS.maxTests, 'tests'),
      risks: list(input.risks, 1, PROPOSAL_LIMITS.maxRisks, 'risks'),
      rollback: text(input.rollback, 20, 'rollback'),
      outOfScope: Array.isArray(input.outOfScope)
        ? list(input.outOfScope, 0, 10, 'outOfScope', 5)
        : [],
      effort,
    },
  };
}

export const proposalInputSchema = {
  type: 'object',
  properties: {
    summary: { type: 'string', description: 'o que muda e por quê, em até 5 frases' },
    files: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'caminho relativo à raiz' },
          change: { type: 'string', description: 'o que muda neste arquivo' },
          isNew: { type: 'boolean', description: 'true se o arquivo será criado' },
        },
        required: ['path', 'change', 'isNew'],
        additionalProperties: false,
      },
    },
    steps: { type: 'array', items: { type: 'string' }, description: 'passos em ordem' },
    tests: { type: 'array', items: { type: 'string' }, description: 'testes a criar ou ajustar' },
    risks: { type: 'array', items: { type: 'string' }, description: 'riscos e como mitigar' },
    rollback: { type: 'string', description: 'como desfazer com segurança' },
    outOfScope: { type: 'array', items: { type: 'string' } },
    effort: { type: 'string', enum: ['S', 'M', 'L'] },
  },
  required: ['summary', 'files', 'steps', 'tests', 'risks', 'rollback', 'effort'],
  additionalProperties: false,
} as const;
