import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type Anthropic from '@anthropic-ai/sdk';
import { RepositorySandbox, runBuilderAgent } from './builder-agent.js';

function fakeRepo(): string {
  const root = mkdtempSync(join(tmpdir(), 'builder-'));
  writeFileSync(join(root, 'package.json'), '{"name":"x"}');
  writeFileSync(join(root, 'README.md'), '# Projeto\nlinha 2\nTODO: melhorar busca\n');
  writeFileSync(join(root, '.env'), 'ANTHROPIC_API_KEY=segredo');
  writeFileSync(join(root, '.env.example'), 'ANTHROPIC_API_KEY=');
  mkdirSync(join(root, 'node_modules', 'pkg'), { recursive: true });
  writeFileSync(join(root, 'node_modules', 'pkg', 'index.js'), 'TODO: dependencia');
  mkdirSync(join(root, 'src'));
  writeFileSync(join(root, 'src', 'app.ts'), 'export const a = 1; // TODO: validar');
  return root;
}

describe('RepositorySandbox', () => {
  it('lists, reads and searches the repository, hiding secrets and dependencies', async () => {
    const repo = await RepositorySandbox.open(fakeRepo());
    const listing = await repo.list('.');
    expect(listing).toContain('README.md');
    expect(listing).toContain('src/');
    expect(listing).toContain('.env.example');
    expect(listing).not.toMatch(/^\.env$/m);
    expect(listing).not.toContain('node_modules');

    expect(await repo.read('README.md', 2, 2)).toBe(
      '2\tlinha 2\n… (4 linhas; continue com startLine=3)',
    );
    const found = await repo.search('todo');
    expect(found).toContain('README.md:3: TODO: melhorar busca');
    expect(found).toContain('src/app.ts:1:');
    expect(found).not.toContain('node_modules');
    expect(found).not.toContain('segredo');
  });

  it('refuses paths outside the repository, absolute paths and hidden files', async () => {
    const repo = await RepositorySandbox.open(fakeRepo());
    await expect(repo.read('.env')).rejects.toThrow(/não disponível/);
    await expect(repo.read('../package.json')).rejects.toThrow();
    await expect(repo.read('node_modules/pkg/index.js')).rejects.toThrow(/não disponível/);
    await expect(repo.read('/etc/passwd')).rejects.toThrow(/relativos/);
    await expect(repo.search('(')).rejects.toThrow(/inválida/);
  });
});

describe('runBuilderAgent', () => {
  it('keeps only valid insights and only files that exist', async () => {
    const replies = [
      {
        stop_reason: 'tool_use',
        content: [
          {
            type: 'tool_use',
            id: '1',
            name: 'submit_insight',
            input: {
              title: 'Busca de solicitações por CPF',
              category: 'FEATURE',
              priority: 'HIGH',
              area: 'Solicitações',
              description: 'Hoje a busca de solicitações aceita só o código e o nome do cliente.',
              rationale:
                'Analistas recebem o CPF por telefone e precisam localizar o caso rapidamente.',
              suggestion:
                'Aceitar CPF (com ou sem máscara) no filtro q da listagem de solicitações.',
              files: ['src/app.ts:1', 'nao/existe.ts', '.env'],
            },
          },
          {
            type: 'tool_use',
            id: '2',
            name: 'submit_insight',
            input: { title: 'Uma ideia qualquer', category: 'MAGIC', priority: 'HIGH' },
          },
          {
            type: 'tool_use',
            id: '3',
            name: 'submit_insight',
            input: {
              title: 'Teste de registro',
              category: 'DOCUMENTATION',
              priority: 'LOW',
              area: 'Teste',
              description: 'Teste',
              rationale: 'Teste',
              suggestion: 'Teste',
              files: [],
            },
          },
        ],
      },
      { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Analisei o README.' }] },
    ];
    const client = {
      messages: {
        create: async () => ({
          ...replies.shift()!,
          usage: { input_tokens: 10, output_tokens: 5 },
        }),
      },
    } as unknown as Pick<Anthropic, 'messages'>;
    const r = await runBuilderAgent({
      client,
      model: 'claude-haiku-5-5',
      sourceDir: fakeRepo(),
      maxTurns: 5,
      maxCostUsd: 1,
    });
    expect(r.agent.stop).toBe('done');
    expect(r.insights).toEqual([
      expect.objectContaining({ title: 'Busca de solicitações por CPF', files: ['src/app.ts'] }),
    ]);
    expect(r.agent.toolCalls[1]).toMatchObject({ ok: false, output: 'Erro: category inválida.' });
    expect(r.agent.toolCalls[2]).toMatchObject({ ok: false });
    expect(r.agent.toolCalls[2]!.output).toMatch(/insights de teste/);
  });
});
