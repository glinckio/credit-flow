import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * Implementation sandbox (ADR-0013, Phase 6, decision D3 = Docker).
 *
 * Code written by the agent is only ever EXECUTED here: a throwaway container
 * with no network (--network none), no secrets or .env (none are passed), all
 * capabilities dropped, the unprivileged user, CPU/memory/process limits, and
 * the working tree mounted READ-ONLY (copied inside before installing).
 * Only the fixed checks below can run — never a command chosen by the model.
 */

export const SANDBOX_CHECKS = {
  typecheck: {
    label: 'Typecheck',
    command: 'pnpm --filter @creditflow/shared build && pnpm -r typecheck',
  },
  lint: { label: 'Lint', command: 'pnpm lint' },
  'unit-tests': {
    label: 'Testes unitários (shared, api, web)',
    command: 'pnpm --filter @creditflow/shared build && pnpm -r test',
  },
  format: { label: 'Formatação', command: 'pnpm format:check' },
} as const;
export type CheckName = keyof typeof SANDBOX_CHECKS;
export const CHECK_NAMES = Object.keys(SANDBOX_CHECKS) as CheckName[];

export interface CheckResult {
  name: CheckName;
  ok: boolean;
  exitCode: number | null;
  durationMs: number;
  /** Last lines of the check's output (agent-written code may print anything: shown as data). */
  outputTail: string;
}

export interface SandboxRun {
  /** Setup (copy + offline install + prisma generate) succeeded. */
  setupOk: boolean;
  setupOutput: string;
  timedOut: boolean;
  checks: CheckResult[];
}

export interface Sandbox {
  available(): Promise<{ ok: boolean; reason: string | null; image: string }>;
  run(worktreeDir: string, checks: readonly CheckName[], signal?: AbortSignal): Promise<SandboxRun>;
}

const TAIL_CHARS = 6000;
const tail = (s: string, n = TAIL_CHARS) => (s.length > n ? `…\n${s.slice(-n)}` : s);

/** Image tag derived from the lockfile: a dependency change requires a new image build. */
export async function sandboxImageTag(repoRoot: string): Promise<string> {
  const lock = await readFile(join(repoRoot, 'pnpm-lock.yaml'));
  return `creditflow-agent-sandbox:${createHash('sha256').update(lock).digest('hex').slice(0, 12)}`;
}

/** The shell script run inside the container. Check names come from SANDBOX_CHECKS only. */
export function sandboxScript(checks: readonly CheckName[]): string {
  const steps = checks.map((c) => {
    const cmd = SANDBOX_CHECKS[c].command;
    return `echo "@@CHECK_START ${c} $(date +%s%3N)"; ( ${cmd} ) 2>&1; echo "@@CHECK_END ${c} $? $(date +%s%3N)"`;
  });
  return [
    'set -u',
    // Dependencies were installed in /deps when the image was built; only the source is copied.
    // Host build output, dependencies (Windows junctions), runtime data and generated code never cross over.
    'tar -C /src --exclude=node_modules --exclude=.git --exclude=dist --exclude=./var --exclude=generated -cf - . | tar -C /deps -xf -',
    // Defense in depth: no environment files or keys inside the sandbox, even if present in the source.
    String.raw`find /deps -path /deps/node_modules -prune -o \( -name '.env*' ! -name '.env.example' -o -name '*.pem' -o -name '*.key' \) -type f -exec rm -f {} +`,
    'cd /deps',
    'if ! cmp -s pnpm-lock.yaml /pnpm/lockfile.baseline; then echo "O lockfile mudou: dependências não podem ser alteradas pelo agente (ou a imagem está desatualizada)."; echo "@@SETUP_FAILED lockfile"; exit 90; fi',
    'if ! (cd apps/api && pnpm exec prisma generate >/tmp/prisma.log 2>&1); then tail -n 30 /tmp/prisma.log; echo "@@SETUP_FAILED prisma"; exit 91; fi',
    'echo "@@SETUP_OK"',
    ...steps,
  ].join('\n');
}

/** Parses the markers printed by sandboxScript. */
export function parseSandboxOutput(
  out: string,
  checks: readonly CheckName[],
  timedOut: boolean,
): SandboxRun {
  const setupOk = out.includes('@@SETUP_OK');
  const setupOutput = tail(setupOk ? out.slice(0, out.indexOf('@@SETUP_OK')) : out, 4000);
  const results: CheckResult[] = [];
  for (const name of checks) {
    const start = new RegExp(`@@CHECK_START ${name} (\\d+)`).exec(out);
    const end = new RegExp(`@@CHECK_END ${name} (\\d+) (\\d+)`).exec(out);
    if (!start) {
      results.push({
        name,
        ok: false,
        exitCode: null,
        durationMs: 0,
        outputTail: setupOk
          ? '(não executado: tempo esgotado)'
          : '(não executado: preparação falhou)',
      });
      continue;
    }
    const body = out.slice(start.index + start[0].length, end ? end.index : undefined);
    const exitCode = end ? Number(end[1]) : null;
    results.push({
      name,
      ok: exitCode === 0,
      exitCode,
      durationMs: end ? Number(end[2]) - Number(start[1]) : 0,
      outputTail: tail(body.trim()),
    });
  }
  return { setupOk, setupOutput, timedOut, checks: results };
}

export class DockerSandbox implements Sandbox {
  constructor(
    private readonly repoRoot: string,
    private readonly timeoutMs = 20 * 60 * 1000,
  ) {}

  async available() {
    const image = await sandboxImageTag(this.repoRoot).catch(() => 'creditflow-agent-sandbox:?');
    const docker = await exec('docker', ['version', '--format', '{{.Server.Version}}'], 15_000);
    if (docker.code !== 0)
      return { ok: false, reason: 'Docker não está disponível neste servidor.', image };
    const inspect = await exec(
      'docker',
      ['image', 'inspect', image, '--format', '{{.Id}}'],
      15_000,
    );
    if (inspect.code !== 0)
      return {
        ok: false,
        reason: `Imagem do sandbox ausente ou desatualizada (${image}). Rode: pnpm --filter @creditflow/api sandbox:build`,
        image,
      };
    return { ok: true, reason: null, image };
  }

  async run(worktreeDir: string, checks: readonly CheckName[], signal?: AbortSignal) {
    const image = await sandboxImageTag(this.repoRoot);
    const name = `cf-sandbox-${randomBytes(6).toString('hex')}`;
    const args = [
      'run',
      '--rm',
      '--name',
      name,
      '--network',
      'none',
      '--cap-drop',
      'ALL',
      '--security-opt',
      'no-new-privileges',
      '--user',
      'node',
      '--cpus',
      '2',
      '--memory',
      '4g',
      '--pids-limit',
      '1024',
      '-v',
      `${worktreeDir}:/src:ro`,
      image,
      'sh',
      '-c',
      sandboxScript(checks),
    ];
    const r = await exec('docker', args, this.timeoutMs, signal, () => {
      void exec('docker', ['kill', name], 15_000);
    });
    return parseSandboxOutput(r.out, checks, r.timedOut);
  }
}

/** Spawns without a shell (arguments are never interpreted). */
function exec(
  cmd: string,
  args: string[],
  timeoutMs: number,
  signal?: AbortSignal,
  onKill?: () => void,
): Promise<{ code: number | null; out: string; timedOut: boolean }> {
  return new Promise((resolve) => {
    let out = '';
    let timedOut = false;
    const child = spawn(cmd, args, { shell: false, windowsHide: true });
    const kill = () => {
      onKill?.();
      child.kill();
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, timeoutMs);
    signal?.addEventListener('abort', kill, { once: true });
    const keep = (d: Buffer) => {
      out += d.toString('utf8');
      if (out.length > 2_000_000) out = out.slice(-1_000_000);
    };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    child.on('error', () => {
      clearTimeout(timer);
      resolve({ code: null, out, timedOut });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', kill);
      resolve({ code, out, timedOut });
    });
  });
}
