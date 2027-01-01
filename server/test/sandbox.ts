/**
 * Starts the real sandbox server without its container. When a program ends it stops every process it can reach,
 * so here it gets its own world of processes and folders. Null on a machine where that is not possible.
 */
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

const APART = ['--user', '--map-root-user', '--mount', '--pid', '--ipc', '--fork', '--kill-child', '--mount-proc'];
export const canStartSandbox = spawnSync('unshare', [...APART, 'true']).status === 0;

export async function startSandbox(allowLocal = true) {
  const spaces = mkdtempSync(path.join(tmpdir(), 'spaces-'));
  chmodSync(spaces, 0o700);
  if (!canStartSandbox && process.env.CI) throw new Error('The sandbox has to run in the checks: unshare did not work.');
  if (!canStartSandbox) return { spaces, url: '', close: async () => {} };
  const port = await new Promise<number>((resolve) => { const s = createServer().listen(0, () => { const p = (s.address() as { port: number }).port; s.close(() => resolve(p)); }); });
  // Its own /tmp and shared memory, because it empties those.
  const script = `set -e
mount -t tmpfs none /mnt; mkdir /mnt/spaces /mnt/run; mount --bind "$1" /mnt/spaces
for place in /dev/shm /tmp; do mount -t tmpfs none $place; done
export SPACES_DIR=/mnt/spaces CURRENT_LINK=/mnt/run/current PORT="$2"
exec "$3" "$4"`;
  const python = process.env.SANDBOX_PYTHON ?? 'python3';
  const child = spawn('unshare', [...APART, 'bash', '-c', script, 'x', spaces, String(port), python, path.resolve(import.meta.dirname, '../../sandbox/server.py')], { stdio: ['ignore', 'inherit', 'inherit'], env: { PATH: process.env.PATH, ...(allowLocal && { ALLOW_LOCAL: '1' }) } });
  for (let i = 0; i < 100; i++) {
    if (await fetch(`http://127.0.0.1:${port}/`).then(() => true, () => false)) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  return { spaces, url: `http://127.0.0.1:${port}`, close: async () => { child.kill('SIGKILL'); } };
}
