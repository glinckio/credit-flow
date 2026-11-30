import { describe, expect, it } from 'vitest';
import { isActiveAgentRequest, screenAgentRequestText } from './agent-ops.js';
import { cpfCheckDigits, cnpjCheckDigits } from './validators/cpf-cnpj.js';

const validCpf = cpfCheckDigits('529982247');
const validCnpj = cnpjCheckDigits('112223330001');

describe('screenAgentRequestText', () => {
  it('accepts a project-analysis request and trims it', () => {
    const r = screenAgentRequestText(
      '  Analise o projeto e identifique melhorias de arquitetura, segurança e performance.  ',
    );
    expect(r).toEqual({
      ok: true,
      text: 'Analise o projeto e identifique melhorias de arquitetura, segurança e performance.',
    });
  });

  it('rejects too short and too long text', () => {
    expect(screenAgentRequestText('analise')).toEqual({ ok: false, problems: ['too-short'] });
    expect(screenAgentRequestText('a'.repeat(2001))).toMatchObject({ problems: ['too-long'] });
  });

  it('rejects valid CPF and CNPJ, formatted or not', () => {
    const formatted = `${validCpf.slice(0, 3)}.${validCpf.slice(3, 6)}.${validCpf.slice(6, 9)}-${validCpf.slice(9)}`;
    for (const doc of [validCpf, formatted, validCnpj]) {
      expect(
        screenAgentRequestText(`Investigue a solicitação do cliente ${doc} no sistema`),
      ).toEqual({ ok: false, problems: ['personal-document'] });
    }
  });

  it('rejects e-mails and long digit sequences (account, card, phone)', () => {
    expect(
      screenAgentRequestText('Veja por que fulano@empresa.com.br não recebe notificações'),
    ).toMatchObject({ problems: ['email'] });
    expect(
      screenAgentRequestText('Analise o fluxo do cartão 4111 1111 1111 1111 no checkout'),
    ).toMatchObject({ problems: ['long-number'] });
  });

  it('keeps short numbers, versions and dates', () => {
    expect(
      screenAgentRequestText('Revise o ADR-0011 e a versão 7.10 do Prisma até 28/11/2026, 3 itens'),
    ).toMatchObject({ ok: true });
  });

  it('strips control characters', () => {
    const r = screenAgentRequestText('Analise\u0000 a segurança\u0007 do módulo de documentos');
    expect(r).toEqual({ ok: true, text: 'Analise a segurança do módulo de documentos' });
  });
});

describe('isActiveAgentRequest', () => {
  it('treats queued, planning, running and consolidating as active', () => {
    expect(
      ['QUEUED', 'PLANNING', 'RUNNING', 'CONSOLIDATING'].every((s) =>
        isActiveAgentRequest(s as never),
      ),
    ).toBe(true);
    expect(isActiveAgentRequest('PARTIAL')).toBe(false);
  });
});
