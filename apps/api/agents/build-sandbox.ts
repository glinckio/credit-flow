/**
 * Builds the Docker image of the implementation sandbox (ADR-0013, Phase 6).
 *
 *   pnpm --filter @creditflow/api sandbox:build
 *
 * The build context holds ONLY the package manifests, the lockfile and pnpm
 * configuration (no source, no .env). The image downloads the lockfile's
 * packages into its pnpm store; at run time the container has no network.
 * Rebuild after any lockfile change (the tag is derived from it).
 */
import { spawn } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { REPO_ROOT } from '../src/infra/storage/storage.module.js';
import { sandboxImageTag } from '../src/modules/agent-ops/implementation/sandbox.js';

const MANIFESTS = [
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  '.npmrc',
  'apps/api/package.json',
  'apps/web/package.json',
  'packages/shared/package.json',
  'e2e/package.json',
];

const ctx = await mkdtemp(join(tmpdir(), 'cf-sandbox-ctx-'));
try {
  for (const f of MANIFESTS) {
    const to = join(ctx, 'manifests', f);
    await mkdir(dirname(to), { recursive: true });
    await copyFile(join(REPO_ROOT, f), to);
  }
  const tag = await sandboxImageTag(REPO_ROOT);
  console.log(`Construindo ${tag} (só manifests e lockfile; sem código nem segredos)…`);
  const code = await new Promise<number | null>((resolve) => {
    const p = spawn(
      'docker',
      ['build', '-t', tag, '-f', join(REPO_ROOT, 'infra/agent-sandbox/Dockerfile'), ctx],
      { stdio: 'inherit', shell: false },
    );
    p.on('close', resolve);
    p.on('error', () => resolve(null));
  });
  if (code !== 0) {
    console.error('Falha ao construir a imagem do sandbox.');
    process.exitCode = 1;
  } else console.log(`Imagem pronta: ${tag}`);
} finally {
  await rm(ctx, { recursive: true, force: true });
}
