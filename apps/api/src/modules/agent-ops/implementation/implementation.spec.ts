import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { CHECKS_TOOL, decideToolUse, minimalEnv } from './agent.js';
import { CHECK_NAMES, parseSandboxOutput, sandboxScript } from './sandbox.js';
import { GitWorkspace, isWritablePath } from './workspace.js';

const root = join(tmpdir(), 'wt-root');

describe('implementation agent permission policy (Phase 6)', () => {
  it('allows reads and edits only inside the working copy', () => {
    expect(decideToolUse(root, 'Read', { file_path: join(root, 'src/a.ts') })).toEqual({
      allowed: true,
    });
    expect(decideToolUse(root, 'Edit', { file_path: join(root, 'apps/api/src/x.ts') })).toEqual({
      allowed: true,
    });
    expect(
      decideToolUse(root, 'Read', { file_path: join(root, '..', 'credit-flow', '.env') }).allowed,
    ).toBe(false);
    expect(
      decideToolUse(root, 'Write', { file_path: resolve(root, '..', '..', 'outside', 'x.ts') })
        .allowed,
    ).toBe(false);
  });

  it('protects secrets, git internals, CI, infra, dependencies and runtime data', () => {
    for (const p of [
      '.env',
      '.git/config',
      '.github/workflows/ci.yml',
      'infra/agent-sandbox/Dockerfile',
      'node_modules/x/index.js',
      'var/storage/doc',
      'keys/server.pem',
    ])
      expect(decideToolUse(root, 'Write', { file_path: join(root, p) }).allowed, p).toBe(false);
    expect(decideToolUse(root, 'Read', { file_path: join(root, '.env') }).allowed).toBe(false);
    expect(decideToolUse(root, 'Edit', { file_path: join(root, '.env.example') }).allowed).toBe(
      true,
    );
  });

  it('denies shell, web and anything unknown; allows only the sandboxed checks tool', () => {
    for (const t of ['Bash', 'WebFetch', 'WebSearch', 'Task', 'mcp__other__x'])
      expect(decideToolUse(root, t, {}).allowed, t).toBe(false);
    expect(decideToolUse(root, CHECKS_TOOL, { checks: ['lint'] })).toEqual({ allowed: true });
    expect(decideToolUse(root, 'Glob', { pattern: '../**/*.ts' }).allowed).toBe(false);
  });

  it('passes no inherited secrets to the SDK process', () => {
    process.env.DATABASE_URL = 'postgresql://secret';
    const env = minimalEnv('test-key');
    expect(env.ANTHROPIC_API_KEY).toBe('test-key');
    expect(env.DATABASE_URL).toBeUndefined();
    expect(Object.keys(env).every((k) => !/DATABASE|SECRET|TOKEN|PASSWORD/i.test(k))).toBe(true);
  });

  it('classifies writable paths', () => {
    expect(isWritablePath(root, 'packages/shared/src/x.ts')).toEqual({
      ok: true,
      rel: 'packages/shared/src/x.ts',
    });
    expect(isWritablePath(root, '../outside.ts')).toMatchObject({ ok: false });
  });
});

describe('sandbox script and output', () => {
  it('runs only fixed checks over a copy, with dependencies frozen in the image', () => {
    const s = sandboxScript(['lint', 'format']);
    expect(s).toContain('tar -C /src --exclude=node_modules --exclude=.git');
    expect(s).toContain('cmp -s pnpm-lock.yaml /pnpm/lockfile.baseline');
    expect(s).not.toContain('pnpm install');
    // Environment files and keys are removed from the copy (defense in depth).
    expect(s).toContain("-name '.env*' ! -name '.env.example'");
    expect(s).toContain('@@CHECK_START lint');
    expect(s).toContain('pnpm format:check');
    expect(s).not.toContain('typecheck');
  });

  it('parses markers into per-check results', () => {
    const out = [
      'installing…',
      '@@SETUP_OK',
      '@@CHECK_START lint 1000',
      'all good',
      '@@CHECK_END lint 0 1500',
      '@@CHECK_START format 1500',
      'src/a.ts needs formatting',
      '@@CHECK_END format 1 1700',
    ].join('\n');
    const r = parseSandboxOutput(out, ['lint', 'format'], false);
    expect(r.setupOk).toBe(true);
    expect(r.checks.map((c) => [c.name, c.ok, c.exitCode, c.durationMs])).toEqual([
      ['lint', true, 0, 500],
      ['format', false, 1, 200],
    ]);
    expect(r.checks[1]!.outputTail).toContain('needs formatting');
  });

  it('reports a failed setup and checks that never ran', () => {
    const r = parseSandboxOutput('ERR_PNPM_NO_OFFLINE\n@@SETUP_FAILED install', CHECK_NAMES, false);
    expect(r.setupOk).toBe(false);
    expect(r.checks.every((c) => !c.ok && c.exitCode === null)).toBe(true);
  });
});

describe('git workspace (temporary repository)', () => {
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  const repo = mkdtempSync(join(tmpdir(), 'cf-repo-'));
  beforeAll(() => {
    git(repo, 'init', '-q', '-b', 'main');
    writeFileSync(join(repo, 'a.txt'), 'um\n');
    git(repo, 'add', '.');
    git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'base');
  });

  it('commits the agent changes on a local branch, removes the copy and never touches the checkout', async () => {
    const ws = new GitWorkspace(repo, join(repo, '..', `wt-${Date.now()}`));
    const h = await ws.create('11111111-2222', 'f1');
    expect(h.branch).toBe('agent/impl-f1-11111111');
    writeFileSync(join(h.dir, 'a.txt'), 'um\ndois\n');
    writeFileSync(join(h.dir, 'b.txt'), 'novo\n');
    const c = await ws.commit(h, 'feat(agent): teste');
    expect(c).toMatchObject({ filesChanged: 2, insertions: 2, deletions: 0 });
    expect(c.commitSha).toMatch(/^[0-9a-f]{40}$/);
    expect(c.patch).toContain('+dois');
    await ws.remove(h);
    expect(git(repo, 'branch', '--list', h.branch)).toContain(h.branch);
    expect(git(repo, 'log', '-1', '--format=%an', h.branch)).toBe('CreditFlow Agentic Ops');
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('um\n');
    expect(git(repo, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('main');
    expect(git(repo, 'remote')).toBe('');
  });

  it('discards an attempt without changes (no branch left)', async () => {
    const ws = new GitWorkspace(repo, join(repo, '..', `wt2-${Date.now()}`));
    const h = await ws.create('33333333-4444', 'f2');
    const c = await ws.commit(h, 'nada');
    expect(c.commitSha).toBeNull();
    await ws.discard(h);
    expect(git(repo, 'branch', '--list', h.branch)).toBe('');
  });
});
