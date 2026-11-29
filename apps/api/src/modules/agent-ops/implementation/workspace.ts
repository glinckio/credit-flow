import { spawn } from 'node:child_process';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

/**
 * Isolated working copy for an implementation (ADR-0013, Phase 6, D6 = local
 * branch only): a `git worktree` on a NEW local branch from the current HEAD.
 * The agent edits only inside it; the result is committed there by code (not
 * by the agent) and the worktree is removed, leaving just the branch.
 *
 * Never: push, fetch, remote access, merge, or touching the user's checkout.
 * Repository hooks never run (empty hooksPath): agent-written files must not
 * execute on the host.
 */

export interface WorkspaceHandle {
  dir: string;
  branch: string;
  baseCommit: string;
}

export interface CommitOutcome {
  commitSha: string | null;
  filesChanged: number;
  insertions: number;
  deletions: number;
  diffStat: string;
  /** Unified diff, clipped. */
  patch: string;
  changedFiles: string[];
}

const MAX_PATCH = 300_000;
const AUTHOR = [
  '-c',
  'user.name=CreditFlow Agentic Ops',
  '-c',
  'user.email=agentic-ops@creditflow.local',
];

/** Paths the agent may never write, even inside the worktree. */
const FORBIDDEN_SEGMENTS = new Set([
  '.git',
  'node_modules',
  '.github',
  '.claude',
  'infra',
  'var',
  'dist',
  'generated',
]);
const SECRET = /(^|\/)\.env(?!\.example$)|\.(pem|key|p12|pfx)$|secret/i;

/** True when `path` (absolute or relative to `root`) is inside the worktree and writable by the agent. */
export function isWritablePath(
  root: string,
  path: string,
): { ok: true; rel: string } | { ok: false; reason: string } {
  const abs = isAbsolute(path) ? resolve(path) : resolve(root, path);
  const rel = relative(resolve(root), abs);
  if (!rel || rel.startsWith('..') || isAbsolute(rel))
    return { ok: false, reason: 'fora da cópia de trabalho' };
  const parts = rel.split(sep);
  if (parts.some((p) => FORBIDDEN_SEGMENTS.has(p))) return { ok: false, reason: 'pasta protegida' };
  const posix = parts.join('/');
  if (SECRET.test(posix)) return { ok: false, reason: 'arquivo de segredo' };
  return { ok: true, rel: posix };
}

/** Read access: inside the worktree, never .git internals or secrets. */
export function isReadablePath(root: string, path: string): boolean {
  const abs = isAbsolute(path) ? resolve(path) : resolve(root, path);
  const rel = relative(resolve(root), abs);
  if (rel.startsWith('..') || isAbsolute(rel)) return false;
  const parts = rel.split(sep);
  return !parts.includes('.git') && !SECRET.test(parts.join('/'));
}

export class GitWorkspace {
  constructor(
    private readonly repoRoot: string,
    private readonly worktreesRoot = join(repoRoot, 'var', 'agent-worktrees'),
  ) {}

  private async git(args: string[], cwd = this.repoRoot) {
    const hooks = await emptyHooksDir();
    return run('git', ['-c', `core.hooksPath=${hooks}`, ...args], cwd);
  }

  async create(id: string, slug: string): Promise<WorkspaceHandle> {
    const head = await this.git(['rev-parse', 'HEAD']);
    if (head.code !== 0) throw new Error('Repositório git indisponível.');
    const baseCommit = head.out.trim();
    const branch = `agent/impl-${slug}-${id.slice(0, 8)}`;
    await mkdir(this.worktreesRoot, { recursive: true });
    const dir = join(this.worktreesRoot, id);
    const add = await this.git(['worktree', 'add', '-b', branch, dir, baseCommit]);
    if (add.code !== 0)
      throw new Error(`Falha ao criar a cópia de trabalho: ${add.out.slice(-300)}`);
    return { dir, branch, baseCommit };
  }

  async commit(h: WorkspaceHandle, message: string): Promise<CommitOutcome> {
    await this.git(['add', '-A'], h.dir);
    const staged = await this.git(['diff', '--cached', '--name-only'], h.dir);
    const changedFiles = staged.out
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    let commitSha: string | null = null;
    if (changedFiles.length) {
      const c = await this.git([...AUTHOR, 'commit', '--no-verify', '-m', message], h.dir);
      if (c.code !== 0) throw new Error(`Falha ao criar o commit: ${c.out.slice(-300)}`);
      commitSha = (await this.git(['rev-parse', 'HEAD'], h.dir)).out.trim();
    }
    const range = `${h.baseCommit}..${h.branch}`;
    const short = (await this.git(['diff', '--shortstat', range])).out.trim();
    const num = (re: RegExp) => Number(re.exec(short)?.[1] ?? 0);
    const patch = (await this.git(['diff', range])).out;
    return {
      commitSha,
      filesChanged: num(/(\d+) files? changed/),
      insertions: num(/(\d+) insertions?/),
      deletions: num(/(\d+) deletions?/),
      diffStat: (await this.git(['diff', '--stat', range])).out.trim().slice(0, 20_000),
      patch: patch.length > MAX_PATCH ? `${patch.slice(0, MAX_PATCH)}\n…[diff truncado]` : patch,
      changedFiles,
    };
  }

  /** Removes the working copy; the branch stays for human review. */
  async remove(h: WorkspaceHandle): Promise<void> {
    await this.git(['worktree', 'remove', '--force', h.dir]);
  }

  /** Discards an attempt that produced nothing: worktree and branch. */
  async discard(h: WorkspaceHandle): Promise<void> {
    await this.remove(h);
    await this.git(['branch', '-D', h.branch]);
  }
}

let hooksDir: string | null = null;
async function emptyHooksDir(): Promise<string> {
  hooksDir ??= await mkdtemp(join(tmpdir(), 'cf-nohooks-'));
  return hooksDir;
}

function run(
  cmd: string,
  args: string[],
  cwd: string,
): Promise<{ code: number | null; out: string }> {
  return new Promise((resolveRun) => {
    let out = '';
    const p = spawn(cmd, args, {
      cwd,
      shell: false,
      windowsHide: true,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    });
    p.stdout.on('data', (d: Buffer) => (out += d.toString('utf8')));
    p.stderr.on('data', (d: Buffer) => (out += d.toString('utf8')));
    p.on('error', () => resolveRun({ code: null, out }));
    p.on('close', (code) => resolveRun({ code, out }));
  });
}
