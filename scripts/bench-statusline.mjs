#!/usr/bin/env node
/**
 * Cold-start latency of `tally statusline`: 50 separate Node processes, each timed
 * from spawn to exit. Uses a throwaway TOKENTALLY_DATA_DIR and prints timings only.
 *
 *   node scripts/bench-statusline.mjs [runs]
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const runs = Number(process.argv[2] ?? 50);
const args = [
  path.join(repo, 'packages/cli/dist/index.js'),
  'statusline',
  '--fixture',
  path.join(repo, 'fixtures/statusline-subscription.json'),
  '--now',
  '1738418400',
  '--no-write',
];
const dataDir = mkdtempSync(path.join(os.tmpdir(), 'tt-bench-'));
const env = { ...process.env, TOKENTALLY_DATA_DIR: dataDir };

const ms = [];
try {
  for (let i = 0; i < runs; i++) {
    const t0 = performance.now();
    const r = spawnSync(process.execPath, args, { env, stdio: ['ignore', 'ignore', 'pipe'] });
    const t1 = performance.now();
    if (r.status !== 0) throw new Error(`run ${i + 1} exited ${r.status}: ${r.stderr}`);
    ms.push(t1 - t0);
  }
} finally {
  rmSync(dataDir, { recursive: true, force: true });
}

ms.sort((a, b) => a - b);
// nearest-rank percentile
const pct = (p) => ms[Math.min(ms.length - 1, Math.ceil((p / 100) * ms.length) - 1)];
const f = (n) => `${n.toFixed(1)} ms`;
console.log(`node ${process.version}, ${process.platform} ${os.release()}, runs ${ms.length}`);
console.log(`min ${f(ms[0])}  p50 ${f(pct(50))}  p95 ${f(pct(95))}  max ${f(ms[ms.length - 1])}`);
