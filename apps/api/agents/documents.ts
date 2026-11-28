import { DocumentType, ExtractedFieldKey as K, formatCpf } from '@creditflow/shared';
import { F, buildDocument, materialize } from '../evals/dataset/builder.js';

/**
 * Synthetic person of a scenario. The documents the operator agent attaches
 * are built in code from it (with a real text layer): the agent picks WHICH
 * document to attach, never its content, so it cannot invent data.
 */
export interface Persona {
  name: string;
  cpf: string;
  /** ISO date. */
  birthDate: string;
  email: string;
  phone: string;
  address: {
    street: string;
    number: string;
    district: string;
    city: string;
    state: string;
    zipCode: string;
  };
  /** As printed on the payslip ("R$ 5.000,00"). */
  payslip: { gross: string; net: string };
}

export const DOCUMENT_KINDS = {
  identification: { type: DocumentType.IDENTIFICATION, file: 'rg.pdf' },
  payslip: { type: DocumentType.PROOF_OF_INCOME, file: 'holerite.pdf' },
  bank_statement: { type: DocumentType.BANK_STATEMENT, file: 'extrato.pdf' },
} as const;
export type DocumentKind = keyof typeof DOCUMENT_KINDS;

const br = (iso: string) => iso.split('-').reverse().join('/');

export function buildPersonaDocument(p: Persona, kind: DocumentKind): Buffer {
  const lines =
    kind === 'identification'
      ? [
          'CARTEIRA DE IDENTIDADE (FICTICIA)',
          F(K.HOLDER_NAME, 'Nome', p.name),
          F(K.HOLDER_TAX_ID, 'CPF', formatCpf(p.cpf)),
          F(K.BIRTH_DATE, 'Data de nascimento', br(p.birthDate)),
        ]
      : kind === 'payslip'
        ? [
            'HOLERITE - DEMONSTRATIVO DE PAGAMENTO',
            F(K.HOLDER_NAME, 'Funcionario', p.name),
            F(K.HOLDER_TAX_ID, 'CPF', formatCpf(p.cpf)),
            F(K.REFERENCE_MONTH, 'Competencia', '10/2026'),
            F(K.GROSS_MONTHLY_INCOME, 'Total de vencimentos (bruto)', p.payslip.gross),
            'Descontos: INSS e IRRF',
            F(K.NET_MONTHLY_INCOME, 'Liquido a receber', p.payslip.net),
          ]
        : [
            'EXTRATO BANCARIO (FICTICIO)',
            F(K.HOLDER_NAME, 'Titular', p.name),
            F(K.HOLDER_TAX_ID, 'CPF', formatCpf(p.cpf)),
            F(K.PERIOD_START, 'Periodo inicial', '01/10/2026'),
            F(K.PERIOD_END, 'Periodo final', '31/10/2026'),
          ];
  const doc = buildDocument({
    caseId: 'agents',
    id: kind,
    declaredType: DOCUMENT_KINDS[kind].type,
    pages: [{ lines }],
  });
  return materialize(doc).bytes;
}
