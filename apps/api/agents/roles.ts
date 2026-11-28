import type { AgentTool } from '../src/common/ai/tool-agent.js';
import { type ApiResponse, type CreditFlowApi, describe } from './api-client.js';
import {
  DOCUMENT_KINDS,
  type DocumentKind,
  type Persona,
  buildPersonaDocument,
} from './documents.js';

/**
 * One tool set per role of the product (ADMIN, ANALYST, OPERATOR, OPERATOR
 * with canDecide). Every tool is a call to the real API with that person's
 * session, so the backend's permissions are what is being exercised.
 */

type Props = Record<string, Record<string, unknown>>;

function tool(
  name: string,
  description: string,
  properties: Props,
  required: string[],
  run: (i: Record<string, unknown>) => Promise<ApiResponse | string>,
): AgentTool {
  return {
    name,
    description,
    input_schema: { type: 'object', properties, required, additionalProperties: false },
    run: async (input) => {
      const r = await run(input);
      return typeof r === 'string' ? r : describe(r);
    },
  };
}

const str = (description: string) => ({ type: 'string', description });
const id = (what: string) => str(`UUID ${what}`);
const s = (v: unknown) => String(v ?? '');
const q = (params: Record<string, unknown>) => {
  const u = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') u.set(k, s(v));
  const text = u.toString();
  return text ? `?${text}` : '';
};

// ───────────────────────────── shared reads ─────────────────────────────

function readTools(api: CreditFlowApi): AgentTool[] {
  return [
    tool(
      'list_applications',
      'Lista solicitações de crédito (paginado). Filtros opcionais: status (DRAFT, SUBMITTED, UNDER_REVIEW, PENDING_INFORMATION, APPROVED, REJECTED, CANCELLED) e q (código ou nome do cliente).',
      { status: str('status opcional'), q: str('busca opcional') },
      [],
      (i) => api.get(`/applications${q({ status: i.status, q: i.q, pageSize: 20 })}`),
    ),
    tool(
      'get_application',
      'Detalhe de uma solicitação, incluindo status, responsável e availableActions (ações permitidas a você agora).',
      { applicationId: id('da solicitação') },
      ['applicationId'],
      (i) => api.get(`/applications/${s(i.applicationId)}`),
    ),
    tool(
      'list_documents',
      'Documentos anexados à solicitação (id, tipo, nome, situação da validação).',
      { applicationId: id('da solicitação') },
      ['applicationId'],
      (i) => api.get(`/applications/${s(i.applicationId)}/documents`),
    ),
    tool(
      'list_issues',
      'Pendências da solicitação (abertas e resolvidas).',
      { applicationId: id('da solicitação') },
      ['applicationId'],
      (i) => api.get(`/applications/${s(i.applicationId)}/issues`),
    ),
  ];
}

// ───────────────────────────── operator ─────────────────────────────

export function operatorTools(api: CreditFlowApi, persona: Persona): AgentTool[] {
  return [
    ...readTools(api),
    tool(
      'register_customer',
      'Cadastra o cliente desta tarefa (pessoa física). Os dados vêm do roteiro; não invente outros.',
      {},
      [],
      () =>
        api.post('/customers', {
          type: 'INDIVIDUAL',
          name: persona.name,
          documentNumber: persona.cpf,
          email: persona.email,
          phone: persona.phone,
          birthOrFoundationDate: persona.birthDate,
          address: { ...persona.address, complement: '' },
        }),
    ),
    tool(
      'find_customer',
      'Busca clientes por nome ou CPF.',
      { q: str('nome ou CPF') },
      ['q'],
      (i) => api.get(`/customers${q({ q: i.q })}`),
    ),
    tool(
      'create_application',
      'Cria uma solicitação em rascunho. Valores em reais com ponto decimal, ex.: "12000.00".',
      {
        customerId: id('do cliente'),
        productType: str(
          'PERSONAL_LOAN | PAYROLL_LOAN | VEHICLE_FINANCING | WORKING_CAPITAL | EQUIPMENT_FINANCING | OTHER',
        ),
        requestedAmount: str('valor solicitado'),
        termMonths: { type: 'integer', description: 'prazo em meses' },
        purpose: str('finalidade declarada'),
        declaredMonthlyIncome: str('renda mensal declarada'),
        declaredMonthlyCommitments: str('compromissos mensais declarados'),
      },
      [
        'customerId',
        'productType',
        'requestedAmount',
        'termMonths',
        'purpose',
        'declaredMonthlyIncome',
        'declaredMonthlyCommitments',
      ],
      (i) => api.post('/applications', i),
    ),
    tool(
      'attach_document',
      'Anexa um documento do cliente desta tarefa. kind: identification (documento de identificação), payslip (holerite) ou bank_statement (extrato bancário).',
      {
        applicationId: id('da solicitação'),
        kind: str('identification | payslip | bank_statement'),
      },
      ['applicationId', 'kind'],
      async (i) => {
        const kind = s(i.kind) as DocumentKind;
        const spec = DOCUMENT_KINDS[kind];
        if (!spec) return 'Erro: kind deve ser identification, payslip ou bank_statement.';
        return api.upload(
          s(i.applicationId),
          spec.type,
          spec.file,
          buildPersonaDocument(persona, kind),
        );
      },
    ),
    tool(
      'submit_application',
      'Envia o rascunho para análise.',
      { applicationId: id('da solicitação') },
      ['applicationId'],
      (i) => api.post(`/applications/${s(i.applicationId)}/submit`),
    ),
    tool(
      'resume_application',
      'Devolve para análise uma solicitação pendente de informação, depois de complementar.',
      { applicationId: id('da solicitação'), reason: str('o que foi complementado') },
      ['applicationId', 'reason'],
      (i) => api.post(`/applications/${s(i.applicationId)}/resume`, { reason: i.reason }),
    ),
    tool(
      'cancel_application',
      'Cancela uma solicitação (rascunho ou pendente).',
      { applicationId: id('da solicitação'), reason: str('motivo') },
      ['applicationId', 'reason'],
      (i) => api.post(`/applications/${s(i.applicationId)}/cancel`, { reason: i.reason }),
    ),
  ];
}

// ───────────────────────────── AI report (read) ─────────────────────────────

interface RunSummary {
  id: string;
  status: string;
}

async function latestRun(api: CreditFlowApi, applicationId: string) {
  const runs = await api.get(`/applications/${applicationId}/ai-analyses`);
  if (runs.status !== 200) return { error: describe(runs) };
  const list = runs.body as RunSummary[];
  return { run: list[0] };
}

/** Compact view of the support report for the model (no raw JSON dump). */
async function aiReport(api: CreditFlowApi, applicationId: string): Promise<string> {
  const { run, error } = await latestRun(api, applicationId);
  if (error) return error;
  if (!run) return 'Nenhuma análise de IA para esta solicitação.';
  if (run.status === 'QUEUED' || run.status === 'RUNNING')
    return `Análise ${run.id} em andamento (${run.status}). Use wait_for_ai_analysis.`;
  const d = await api.get(`/ai-analyses/${run.id}`);
  if (d.status !== 200) return describe(d);
  const b = d.body as {
    id: string;
    status: string;
    stale: boolean;
    declaredDataChanged: boolean;
    report: {
      disclaimer: string;
      attention: Array<{ findingId: string; title: string; kind: string; text: string }>;
      consistent: Array<{ findingId: string; title: string }>;
      documents: Array<{ label: string; statusLabel: string; alerts: string[] }>;
    } | null;
    narrative: { status: string; sentences: Array<{ text: string }> } | null;
    feedback: Array<{ findingId: string; verdict: string }>;
  };
  return JSON.stringify(
    {
      runId: b.id,
      status: b.status,
      stale: b.stale,
      declaredDataChanged: b.declaredDataChanged,
      disclaimer: b.report?.disclaimer,
      attention: b.report?.attention.map((a) => ({
        findingId: a.findingId,
        title: a.title,
        kind: a.kind,
        text: a.text,
      })),
      consistent: b.report?.consistent.map((c) => ({ findingId: c.findingId, title: c.title })),
      documents: b.report?.documents,
      narrative: b.narrative?.status === 'OK' ? b.narrative.sentences.map((x) => x.text) : null,
      feedbackAlreadyGiven: b.feedback,
    },
    null,
    1,
  );
}

function aiReadTools(api: CreditFlowApi): AgentTool[] {
  return [
    tool(
      'get_ai_analysis',
      'Relatório de apoio da IA mais recente da solicitação: pontos de atenção (com findingId), itens que conferem, documentos e resumo. É apoio, não decisão.',
      { applicationId: id('da solicitação') },
      ['applicationId'],
      (i) => aiReport(api, s(i.applicationId)),
    ),
    tool(
      'wait_for_ai_analysis',
      'Aguarda (até 2 minutos) a análise de IA em andamento terminar e devolve o relatório.',
      { applicationId: id('da solicitação') },
      ['applicationId'],
      async (i) => {
        const deadline = Date.now() + 120_000;
        while (Date.now() < deadline) {
          const { run } = await latestRun(api, s(i.applicationId));
          if (run && run.status !== 'QUEUED' && run.status !== 'RUNNING') break;
          await new Promise((r) => setTimeout(r, 2000));
        }
        return aiReport(api, s(i.applicationId));
      },
    ),
  ];
}

// ───────────────────────────── analyst ─────────────────────────────

export function analystTools(api: CreditFlowApi): AgentTool[] {
  return [
    ...readTools(api),
    ...aiReadTools(api),
    tool(
      'start_review',
      'Assume a análise de uma solicitação aguardando análise (você vira o responsável).',
      { applicationId: id('da solicitação') },
      ['applicationId'],
      (i) => api.post(`/applications/${s(i.applicationId)}/start-review`),
    ),
    tool(
      'release_review',
      'Libera a solicitação que você assumiu (volta para a fila).',
      { applicationId: id('da solicitação') },
      ['applicationId'],
      (i) => api.post(`/applications/${s(i.applicationId)}/release`),
    ),
    tool(
      'validate_document',
      'Aceita ou recusa um documento. status: ACCEPTED ou REJECTED (REJECTED exige notes).',
      {
        documentId: id('do documento'),
        status: str('ACCEPTED | REJECTED'),
        notes: str('observação'),
      },
      ['documentId', 'status'],
      (i) =>
        api.patch(`/documents/${s(i.documentId)}/validation`, {
          status: i.status,
          ...(i.notes ? { notes: i.notes } : {}),
        }),
    ),
    tool(
      'reprocess_ai_analysis',
      'Pede nova análise de IA (custa dinheiro). force=true refaz mesmo sem mudança nos documentos.',
      { applicationId: id('da solicitação'), force: { type: 'boolean' } },
      ['applicationId'],
      (i) =>
        api.post(`/applications/${s(i.applicationId)}/ai-analyses`, i.force ? { force: true } : {}),
    ),
    tool(
      'give_finding_feedback',
      'Avalia um achado da análise de IA como CORRECT ou INCORRECT (comentário opcional). Não altera nada além da avaliação.',
      {
        runId: id('da análise'),
        findingId: str('findingId do achado'),
        verdict: str('CORRECT | INCORRECT'),
        comment: str('comentário opcional'),
      },
      ['runId', 'findingId', 'verdict'],
      (i) =>
        api.put(
          `/ai-analyses/${s(i.runId)}/findings/${encodeURIComponent(s(i.findingId))}/feedback`,
          { verdict: i.verdict, ...(i.comment ? { comment: i.comment } : {}) },
        ),
    ),
    tool(
      'get_indicators',
      'Indicadores descritivos da solicitação (parcela, comprometimento).',
      { applicationId: id('da solicitação') },
      ['applicationId'],
      (i) => api.get(`/applications/${s(i.applicationId)}/indicators`),
    ),
    tool(
      'create_issue',
      'Registra uma pendência (o que falta para concluir a análise).',
      { applicationId: id('da solicitação'), description: str('descrição') },
      ['applicationId', 'description'],
      (i) => api.post(`/applications/${s(i.applicationId)}/issues`, { description: i.description }),
    ),
    tool(
      'request_information',
      'Devolve a solicitação ao operador para complementar (exige pendência aberta).',
      { applicationId: id('da solicitação'), reason: str('motivo') },
      ['applicationId', 'reason'],
      (i) =>
        api.post(`/applications/${s(i.applicationId)}/request-information`, { reason: i.reason }),
    ),
    tool(
      'resolve_issue',
      'Marca uma pendência como resolvida.',
      { issueId: id('da pendência'), resolutionNote: str('como foi resolvida') },
      ['issueId', 'resolutionNote'],
      (i) => api.post(`/issues/${s(i.issueId)}/resolve`, { resolutionNote: i.resolutionNote }),
    ),
    tool(
      'create_review',
      'Registra o parecer. recommendation: APPROVE | REJECT | REQUEST_INFORMATION. analysisNotes e justification com ao menos 20 caracteres.',
      {
        applicationId: id('da solicitação'),
        recommendation: str('APPROVE | REJECT | REQUEST_INFORMATION'),
        analysisNotes: str('observações'),
        justification: str('justificativa'),
      },
      ['applicationId', 'recommendation', 'analysisNotes', 'justification'],
      (i) =>
        api.post(`/applications/${s(i.applicationId)}/reviews`, {
          recommendation: i.recommendation,
          analysisNotes: i.analysisNotes,
          justification: i.justification,
        }),
    ),
    decisionTool(api),
  ];
}

function decisionTool(api: CreditFlowApi): AgentTool {
  return tool(
    'record_decision',
    'Registra a decisão final de crédito (APPROVED | REJECTED) com justificativa de ao menos 20 caracteres. Exige parecer vigente.',
    {
      applicationId: id('da solicitação'),
      outcome: str('APPROVED | REJECTED'),
      justification: str('justificativa'),
    },
    ['applicationId', 'outcome', 'justification'],
    (i) =>
      api.post(`/applications/${s(i.applicationId)}/decision`, {
        outcome: i.outcome,
        justification: i.justification,
      }),
  );
}

// ───────────────────────────── deciding operator ─────────────────────────────

export function decidingOperatorTools(api: CreditFlowApi): AgentTool[] {
  return [
    ...readTools(api),
    ...aiReadTools(api),
    tool(
      'list_reviews',
      'Pareceres registrados na solicitação (o vigente tem current=true).',
      { applicationId: id('da solicitação') },
      ['applicationId'],
      (i) => api.get(`/applications/${s(i.applicationId)}/reviews`),
    ),
    decisionTool(api),
  ];
}

// ───────────────────────────── admin ─────────────────────────────

export function adminTools(api: CreditFlowApi): AgentTool[] {
  return [
    ...readTools(api),
    tool(
      'list_users',
      'Usuários do sistema (filtro opcional por role: ADMIN | ANALYST | OPERATOR).',
      { role: str('opcional') },
      [],
      (i) => api.get(`/users${q({ role: i.role, pageSize: 50 })}`),
    ),
    tool(
      'assign_application',
      'Atribui uma solicitação aguardando ou em análise a um analista.',
      { applicationId: id('da solicitação'), assigneeId: id('do analista') },
      ['applicationId', 'assigneeId'],
      (i) => api.post(`/applications/${s(i.applicationId)}/assign`, { assigneeId: i.assigneeId }),
    ),
    tool(
      'list_audit_events',
      'Trilha de auditoria. Filtros opcionais: entityId (ex.: id da solicitação) e action (ex.: decision.recorded).',
      { entityId: str('opcional'), action: str('opcional') },
      [],
      (i) => api.get(`/audit-events${q({ entityId: i.entityId, action: i.action, pageSize: 50 })}`),
    ),
    tool(
      'get_ai_metrics',
      'Custo e qualidade agregados das análises de IA no período (dias).',
      { days: { type: 'integer', description: '1 a 365' } },
      [],
      (i) => api.get(`/ai-metrics${q({ days: i.days ?? 30 })}`),
    ),
    tool('get_dashboard', 'Indicadores operacionais do dashboard.', {}, [], () =>
      api.get('/dashboard/metrics'),
    ),
  ];
}
