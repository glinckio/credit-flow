import { readFile, readdir, realpath, stat } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

/**
 * Read-only view of a source tree for agents (ADR-0013): paths are resolved
 * inside the root (real path, no `..`, no absolute paths, no links out);
 * secrets, dependencies, build output and runtime data are invisible. Search
 * is LITERAL: no model-supplied regular expression ever runs in the process.
 */

/** Path segments never listed, read or searched. */
const HIDDEN_SEGMENTS = new Set([
  'node_modules',
  '.git',
  'dist',
  'var',
  'generated',
  'coverage',
  'test-results',
  'playwright-report',
  '.turbo',
  '.claude',
]);
const MAX_FILE_BYTES = 300_000;
const MAX_LINES_PER_READ = 400;
const MAX_SEARCH_RESULTS = 80;
const TEXT_EXTENSIONS = /\.(ts|tsx|js|mjs|cjs|json|md|prisma|sql|css|html|ya?ml|toml|txt)$/i;

function isSecret(name: string): boolean {
  if (name === '.env.example') return false;
  return /^\.env/i.test(name) || /\.(pem|key|p12|pfx)$/i.test(name) || /secret/i.test(name);
}

export class RepositorySandbox {
  private constructor(private readonly root: string) {}

  static async open(dir: string): Promise<RepositorySandbox> {
    const root = await realpath(resolve(dir));
    return new RepositorySandbox(root);
  }

  /** Resolves a repository-relative path, refusing anything outside or hidden. */
  async resolve(path: string): Promise<string> {
    const raw = (path || '.').replaceAll('\\', '/');
    if (isAbsolute(raw)) throw new Error('Use caminhos relativos à raiz do repositório.');
    const target = resolve(this.root, raw);
    const real = await realpath(target).catch(() => {
      throw new Error(`Caminho inexistente: ${path}`);
    });
    if (real !== this.root && !real.startsWith(this.root + sep)) {
      throw new Error('Caminho fora do repositório.');
    }
    const parts = relative(this.root, real).split(sep).filter(Boolean);
    if (parts.some((p) => HIDDEN_SEGMENTS.has(p) || isSecret(p))) {
      throw new Error('Caminho não disponível para os agentes.');
    }
    return real;
  }

  rel(abs: string): string {
    return relative(this.root, abs).split(sep).join('/') || '.';
  }

  async list(path: string): Promise<string> {
    const dir = await this.resolve(path);
    const entries = await readdir(dir, { withFileTypes: true });
    const visible = entries
      .filter((e) => !HIDDEN_SEGMENTS.has(e.name) && !isSecret(e.name))
      .map((e) => (e.isDirectory() ? `${e.name}/` : e.name))
      .sort();
    return visible.join('\n') || '(vazio)';
  }

  async read(path: string, startLine = 1, endLine?: number): Promise<string> {
    const file = await this.resolve(path);
    const info = await stat(file);
    if (!info.isFile()) throw new Error('Não é um arquivo.');
    if (info.size > MAX_FILE_BYTES) throw new Error('Arquivo grande demais para leitura.');
    const lines = (await readFile(file, 'utf8')).split('\n');
    const from = Math.max(1, Math.floor(startLine));
    const to = Math.min(
      lines.length,
      endLine ?? from + MAX_LINES_PER_READ - 1,
      from + MAX_LINES_PER_READ - 1,
    );
    const body = lines
      .slice(from - 1, to)
      .map((l, i) => `${from + i}\t${l}`)
      .join('\n');
    const more =
      to < lines.length ? `\n… (${lines.length} linhas; continue com startLine=${to + 1})` : '';
    return body + more;
  }

  /**
   * Case-insensitive LITERAL search (ADR-0013): no model-supplied regular
   * expression runs in the API process, so a pathological pattern cannot block
   * the event loop. Same visibility rules and limits as `search`.
   */
  async searchText(query: string, path = '.'): Promise<string> {
    const needle = query.trim().toLowerCase();
    if (needle.length < 2 || needle.length > 200)
      throw new Error('O texto buscado deve ter entre 2 e 200 caracteres.');
    const start = await this.resolve(path);
    const out: string[] = [];
    const scan = async (abs: string): Promise<void> => {
      if ((await stat(abs)).size > MAX_FILE_BYTES) return;
      const lines = (await readFile(abs, 'utf8')).split('\n');
      for (let i = 0; i < lines.length && out.length < MAX_SEARCH_RESULTS; i++) {
        if (lines[i]!.toLowerCase().includes(needle))
          out.push(`${this.rel(abs)}:${i + 1}: ${lines[i]!.trim().slice(0, 200)}`);
      }
    };
    const walk = async (dir: string): Promise<void> => {
      for (const e of await readdir(dir, { withFileTypes: true })) {
        if (out.length >= MAX_SEARCH_RESULTS) return;
        if (HIDDEN_SEGMENTS.has(e.name) || isSecret(e.name)) continue;
        const abs = join(dir, e.name);
        if (e.isDirectory()) await walk(abs);
        else if (e.isFile() && TEXT_EXTENSIONS.test(e.name) && e.name !== 'pnpm-lock.yaml')
          await scan(abs);
      }
    };
    const info = await stat(start);
    if (info.isDirectory()) await walk(start);
    else if (info.isFile()) await scan(start);
    return out.length ? out.join('\n') : 'Nenhuma ocorrência.';
  }

  async exists(path: string): Promise<boolean> {
    return this.resolve(path).then(
      () => true,
      () => false,
    );
  }
}
