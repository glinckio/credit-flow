import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RepositorySandbox } from './repository-sandbox.js';

function fakeRepo(): string {
  const root = mkdtempSync(join(tmpdir(), 'sandbox-'));
  writeFileSync(join(root, 'package.json'), '{"name":"x"}');
  writeFileSync(join(root, 'README.md'), '# Projeto\nlinha 2\nTODO: melhorar busca\n');
  writeFileSync(join(root, '.env'), 'ANTHROPIC_API_KEY=segredo');
  writeFileSync(join(root, '.env.example'), 'ANTHROPIC_API_KEY=');
  mkdirSync(join(root, 'node_modules', 'pkg'), { recursive: true });
  writeFileSync(join(root, 'node_modules', 'pkg', 'index.js'), 'TODO: dependencia');
  mkdirSync(join(root, 'src'));
  writeFileSync(join(root, 'src', 'app.ts'), 'export const a = 1; // TODO: validar (a+)+$');
  return root;
}

describe('RepositorySandbox', () => {
  it('lists, reads and searches literally, hiding secrets and dependencies', async () => {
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
    const found = await repo.searchText('todo');
    expect(found).toContain('README.md:3: TODO: melhorar busca');
    expect(found).toContain('src/app.ts:1:');
    expect(found).not.toContain('node_modules');
    expect(await repo.searchText('segredo')).toBe('Nenhuma ocorrência.');
    // Regex metacharacters are plain text: no pattern ever runs.
    expect(await repo.searchText('(a+)+$')).toContain('src/app.ts:1:');
  });

  it('refuses paths outside the repository, absolute paths and hidden files', async () => {
    const repo = await RepositorySandbox.open(fakeRepo());
    await expect(repo.read('.env')).rejects.toThrow(/não disponível/);
    await expect(repo.read('../package.json')).rejects.toThrow();
    await expect(repo.read('node_modules/pkg/index.js')).rejects.toThrow(/não disponível/);
    await expect(repo.read('/etc/passwd')).rejects.toThrow(/relativos/);
    await expect(repo.searchText('a')).rejects.toThrow(/entre 2 e 200/);
    expect(await repo.exists('src/app.ts')).toBe(true);
    expect(await repo.exists('.env')).toBe(false);
  });
});
