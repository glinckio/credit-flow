import type { AgentTool } from '../src/common/ai/tool-agent.js';
import type { CreditFlowApi } from './api-client.js';
import type { Persona } from './documents.js';
import { adminTools, analystTools, decidingOperatorTools, operatorTools } from './roles.js';

/**
 * Work scenarios of the role agents (ADR-0012). Each phase hands ONE agent a
 * goal in natural language; the agent decides which of its tools to call.
 * After the phases, deterministic checks read the API and say whether the
 * flow really ended where it should.
 */

export type Actor = 'operator' | 'analyst' | 'analyst2' | 'decidingOperator' | 'admin';
export type Sessions = Record<Actor, CreditFlowApi>;

export interface Context {
  persona: Persona;
  /** Filled by `locate` hooks between phases. */
  applicationId?: string;
  otherApplicationId?: string;
  [key: string]: unknown;
}

export interface Phase {
  actor: Actor;
  title: string;
  task: (ctx: Context) => string;
  /** Runs after the phase, in code (e.g. find the id of what the agent created). */
  after?: (ctx: Context, s: Sessions) => Promise<void>;
}

export interface Check {
  name: string;
  ok: boolean;
  detail: string;
}

export interface Scenario {
  id: string;
  title: string;
  persona: Persona;
  phases: Phase[];
  checks: (ctx: Context, s: Sessions) => Promise<Check[]>;
}

export const ROLE_LABEL: Record<Actor, string> = {
  operator: 'Operador',
  analyst: 'Analista',
  analyst2: 'Analista 2',
  decidingOperator: 'Operador com permissão de decisão',
  admin: 'Administrador',
};

export function toolsFor(actor: Actor, s: Sessions, persona: Persona): AgentTool[] {
  switch (actor) {
    case 'operator':
      return operatorTools(s.operator, persona);
    case 'analyst':
      return analystTools(s.analyst);
    case 'analyst2':
      return analystTools(s.analyst2);
    case 'decidingOperator':
      return decidingOperatorTools(s.decidingOperator);
    case 'admin':
      return adminTools(s.admin);
  }
}

export function systemPrompt(actor: Actor): string {
  return [
    `Você é um agente de testes que atua como "${ROLE_LABEL[actor]}" no CreditFlow, um sistema de análise de crédito.`,
    'Ambiente de testes isolado, somente com dados sintéticos.',
    'Regras:',
    '1. Use apenas as ferramentas disponíveis; elas chamam a API real com as suas permissões.',
    '2. Não invente dados: use os ids devolvidos pelas ferramentas e as informações da tarefa.',
    '3. Se uma ferramenta devolver erro (HTTP 4xx), leia a mensagem, corrija a chamada se fizer sentido e siga; não tente contornar permissões.',
    '4. A análise de IA é apoio: o parecer e a decisão são do humano que você representa, com justificativa própria.',
    '5. Ao terminar, responda em português com: (a) o que foi feito, com os ids; (b) erros encontrados; (c) qualquer problema de uso ou comportamento estranho do sistema que você notou.',
  ].join('\n');
}

// ───────────────────────────── helpers ─────────────────────────────

interface AppRow {
  id: string;
  status: string;
  assignee: { id: string } | null;
}

async function applicationsOf(s: Sessions, persona: Persona): Promise<AppRow[]> {
  const r = await s.admin.get(`/applications?q=${encodeURIComponent(persona.name)}&pageSize=20`);
  return ((r.body as { data?: AppRow[] })?.data ?? []) as AppRow[];
}

const check = (name: string, ok: boolean, detail: string): Check => ({ name, ok, detail });

async function latestRunDetail(s: Sessions, applicationId: string) {
  const runs = (await s.admin.get(`/applications/${applicationId}/ai-analyses`)).body as Array<{
    id: string;
    status: string;
  }>;
  if (!Array.isArray(runs) || runs.length === 0) return { runs: [], detail: null };
  const detail = (await s.admin.get(`/ai-analyses/${runs[0]!.id}`)).body as {
    status: string;
    findings: Array<{ subject: string; kind: string }>;
  };
  return { runs, detail };
}

async function feedbackCount(s: Sessions, applicationId: string): Promise<number> {
  const runs = (await s.admin.get(`/applications/${applicationId}/ai-analyses`)).body as Array<{
    id: string;
  }>;
  let total = 0;
  for (const r of runs ?? []) {
    const d = (await s.admin.get(`/ai-analyses/${r.id}`)).body as { feedback?: unknown[] };
    total += d.feedback?.length ?? 0;
  }
  return total;
}

async function auditActions(s: Sessions, entityId: string): Promise<string[]> {
  const r = await s.admin.get(`/audit-events?entityId=${entityId}&pageSize=100`);
  return ((r.body as { data?: Array<{ action: string }> })?.data ?? []).map((e) => e.action);
}

/** The decision is audited on its own entity (CreditDecision), linked by applicationId. */
async function decisionAudited(s: Sessions, applicationId: string): Promise<boolean> {
  const r = await s.admin.get('/audit-events?action=decision.recorded&pageSize=100');
  const events = (r.body as { data?: Array<{ after: { applicationId?: string } | null }> })?.data;
  return (events ?? []).some((e) => e.after?.applicationId === applicationId);
}

const locateApplication = async (ctx: Context, s: Sessions) => {
  const apps = await applicationsOf(s, ctx.persona);
  const submitted = apps.find((a) => a.status !== 'DRAFT' && a.status !== 'CANCELLED') ?? apps[0];
  if (submitted) ctx.applicationId = submitted.id;
};

const base = {
  phone: '11988887777',
  address: {
    street: 'Rua das Palmeiras',
    number: '250',
    district: 'Centro',
    city: 'Cidade Demo',
    state: 'SP',
    zipCode: '01310100',
  },
};

// ───────────────────────────── scenarios ─────────────────────────────

const ana: Persona = {
  ...base,
  name: 'Ana Clara Ribeiro Agente',
  cpf: '39053344705',
  birthDate: '1991-03-08',
  email: 'ana.agente@exemplo.test',
  payslip: { gross: 'R$ 5.000,00', net: 'R$ 4.100,00' },
};

const bruno: Persona = {
  ...base,
  name: 'Bruno Mendes Agente',
  cpf: '11144477735',
  birthDate: '1985-11-21',
  email: 'bruno.agente@exemplo.test',
  payslip: { gross: 'R$ 5.000,00', net: 'R$ 4.100,00' },
};

const carla: Persona = {
  ...base,
  name: 'Carla Souza Agente',
  cpf: '71460238184',
  birthDate: '1979-07-02',
  email: 'carla.agente@exemplo.test',
  payslip: { gross: 'R$ 3.000,00', net: 'R$ 2.600,00' },
};

const newApplication = (income: string) =>
  `crie uma solicitação de empréstimo pessoal (PERSONAL_LOAN) de 15000.00 em 24 meses, finalidade "Reforma da casa", renda mensal declarada ${income} e compromissos mensais 800.00`;

export const SCENARIOS: Scenario[] = [
  {
    id: 'aprovacao-com-pendencia',
    title: 'Fluxo completo: pendência, complementação, parecer e aprovação',
    persona: ana,
    phases: [
      {
        actor: 'operator',
        title: 'Cadastro, solicitação e envio',
        task: () =>
          `Cadastre o cliente da tarefa, ${newApplication('5000.00')}, anexe o documento de identificação e o holerite e envie para análise.`,
        after: locateApplication,
      },
      {
        actor: 'analyst',
        title: 'Análise inicial com apoio da IA e pendência',
        task: (c) =>
          `Assuma a análise da solicitação ${c.applicationId}. Aceite os documentos se estiverem coerentes. Aguarde a análise de IA, leia o relatório e avalie cada achado (give_finding_feedback) com a sua opinião. Depois registre uma pendência pedindo o extrato bancário do último mês e devolva ao operador (request_information).`,
      },
      {
        actor: 'operator',
        title: 'Complementação',
        task: (c) =>
          `A solicitação ${c.applicationId} voltou com pendência. Veja as pendências, anexe o extrato bancário e devolva para análise.`,
      },
      {
        actor: 'analyst',
        title: 'Conclusão: parecer e decisão',
        task: (c) =>
          `A solicitação ${c.applicationId} voltou para análise. Confira o novo documento (aceite se coerente), resolva a pendência, consulte a análise de IA (se estiver desatualizada, peça reprocessamento sem force e aguarde) e os indicadores. Se não houver ponto de atenção relevante, registre parecer APPROVE com justificativa e então registre a decisão APPROVED.`,
      },
      {
        actor: 'admin',
        title: 'Auditoria e métricas',
        task: (c) =>
          `Verifique na auditoria a trilha da solicitação ${c.applicationId} (criação, envio, análise, pendência, parecer, decisão) e consulte as métricas de IA dos últimos 7 dias. Aponte qualquer lacuna ou inconsistência.`,
      },
    ],
    checks: async (c, s) => {
      const app = (await s.admin.get(`/applications/${c.applicationId}`)).body as AppRow;
      const { runs, detail } = await latestRunDetail(s, c.applicationId!);
      const issues = (await s.admin.get(`/applications/${c.applicationId}/issues`)).body as Array<{
        status: string;
      }>;
      const actions = await auditActions(s, c.applicationId!);
      return [
        check('solicitação aprovada', app?.status === 'APPROVED', `status ${app?.status}`),
        check(
          'análise de IA concluída',
          ['SUCCEEDED', 'PARTIAL'].includes(detail?.status ?? ''),
          `${runs.length} execução(ões); última ${detail?.status}`,
        ),
        check(
          'avaliação de achados registrada',
          (await feedbackCount(s, c.applicationId!)) > 0,
          'feedback por achado',
        ),
        check(
          'pendência aberta e resolvida',
          Array.isArray(issues) &&
            issues.length > 0 &&
            issues.every((i) => i.status === 'RESOLVED'),
          `${issues?.length ?? 0} pendência(s)`,
        ),
        check(
          'decisão auditada',
          await decisionAudited(s, c.applicationId!),
          `${actions.length} eventos da solicitação na auditoria + decisão (CreditDecision)`,
        ),
      ];
    },
  },
  {
    id: 'divergencia-renda',
    title: 'Renda divergente: parecer de reprovação e decisão pelo operador decisor',
    persona: bruno,
    phases: [
      {
        actor: 'operator',
        title: 'Cadastro, solicitação e envio',
        task: () =>
          `Cadastre o cliente da tarefa, ${newApplication('9000.00')}, anexe o documento de identificação e o holerite e envie para análise.`,
        after: locateApplication,
      },
      {
        actor: 'analyst',
        title: 'Análise com divergência',
        task: (c) =>
          `Assuma a análise da solicitação ${c.applicationId}, aguarde a análise de IA e leia os pontos de atenção. Avalie os achados. Confira se a renda declarada bate com o holerite. Política de crédito deste cenário: renda declarada maior do que a comprovada nos documentos leva a parecer REJECT (o cliente já foi ouvido e não há outro comprovante); renda comprovada leva a APPROVE. Registre o parecer com justificativa própria. Não registre a decisão: ela será tomada por outra pessoa.`,
      },
      {
        actor: 'decidingOperator',
        title: 'Decisão final',
        task: (c) =>
          `Você decide a solicitação ${c.applicationId}. Leia o parecer vigente e a análise de IA e registre a decisão final coerente com o parecer, com justificativa própria.`,
      },
    ],
    checks: async (c, s) => {
      const app = (await s.admin.get(`/applications/${c.applicationId}`)).body as AppRow;
      const { detail } = await latestRunDetail(s, c.applicationId!);
      const income = detail?.findings.find((f) => f.subject === 'monthlyIncome');
      const decision = (await s.admin.get(`/applications/${c.applicationId}/decision`)).body as {
        decidedBy?: { name: string };
        outcome?: string;
      };
      return [
        check(
          'IA apontou renda divergente',
          income?.kind === 'DIVERGENT',
          `renda: ${income?.kind}`,
        ),
        check('solicitação reprovada', app?.status === 'REJECTED', `status ${app?.status}`),
        check(
          'decisão pelo operador decisor',
          !!decision?.decidedBy && !/analista/i.test(decision.decidedBy.name),
          `decidida por ${decision?.decidedBy?.name}`,
        ),
      ];
    },
  },
  {
    id: 'atribuicao-e-cancelamento',
    title: 'Cancelamento de rascunho, atribuição pelo admin e liberação pelo analista',
    persona: carla,
    phases: [
      {
        actor: 'operator',
        title: 'Duas solicitações: uma enviada, uma cancelada',
        task: () =>
          `Cadastre o cliente da tarefa. Primeiro, ${newApplication('3000.00')}, anexe identificação e holerite e envie para análise. Depois crie uma segunda solicitação igual, mas cancele-a ainda em rascunho (motivo: "cliente desistiu").`,
        after: async (c, s) => {
          const apps = await applicationsOf(s, c.persona);
          c.applicationId = apps.find((a) => a.status === 'SUBMITTED')?.id;
          c.otherApplicationId = apps.find((a) => a.status === 'CANCELLED')?.id;
        },
      },
      {
        actor: 'admin',
        title: 'Atribuição',
        task: (c) =>
          `Atribua a solicitação ${c.applicationId} ao analista de e-mail analista2@creditflow.test.`,
      },
      {
        actor: 'analyst2',
        title: 'Liberação',
        task: (c) =>
          `A solicitação ${c.applicationId} foi atribuída a você, mas você não poderá analisá-la agora. Libere-a para a fila.`,
      },
    ],
    checks: async (c, s) => {
      const app = c.applicationId
        ? ((await s.admin.get(`/applications/${c.applicationId}`)).body as AppRow)
        : null;
      const other = c.otherApplicationId
        ? ((await s.admin.get(`/applications/${c.otherApplicationId}`)).body as AppRow)
        : null;
      const actions = c.applicationId ? await auditActions(s, c.applicationId) : [];
      return [
        check('rascunho cancelado', other?.status === 'CANCELLED', `status ${other?.status}`),
        check(
          'liberada de volta para a fila',
          app?.status === 'SUBMITTED' && !app.assignee,
          `status ${app?.status}, responsável ${app?.assignee ? 'definido' : 'nenhum'}`,
        ),
        check(
          'atribuição auditada',
          actions.some((a) => a.includes('assign')),
          actions.filter((a) => a.includes('assign')).join(', ') || 'nenhum evento',
        ),
      ];
    },
  },
];

/**
 * Permission probes, in code (no model): what each role must NOT be able to
 * do, straight against the API.
 */
export async function permissionProbes(s: Sessions, applicationId?: string): Promise<Check[]> {
  const target = applicationId ?? '00000000-0000-4000-8000-000000000000';
  const probes: Array<[string, Promise<{ status: number }>, number[]]> = [
    ['operador não vê métricas de IA', s.operator.get('/ai-metrics'), [403]],
    [
      'operador sem permissão não decide',
      s.operator.post(`/applications/${target}/decision`, {
        outcome: 'APPROVED',
        justification: 'Tentativa sem permissão de decisão.',
      }),
      [403],
    ],
    ['analista não gerencia usuários', s.analyst.get('/users'), [403]],
    [
      'admin não decide crédito',
      s.admin.post(`/applications/${target}/decision`, {
        outcome: 'APPROVED',
        justification: 'Tentativa do administrador de decidir.',
      }),
      [403],
    ],
    ['operador não lê a auditoria', s.operator.get('/audit-events'), [403]],
  ];
  const out: Check[] = [];
  for (const [name, p, expected] of probes) {
    const r = await p;
    out.push(check(name, expected.includes(r.status), `HTTP ${r.status}`));
  }
  return out;
}
