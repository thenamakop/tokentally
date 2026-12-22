#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SPIKE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', '.spike');
mkdirSync(SPIKE_DIR, { recursive: true });

let data = '';
for await (const chunk of process.stdin) data += chunk;

if (data.trim()) {
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const file = join(SPIKE_DIR, `statusline-${ts}.json`);
  writeFileSync(file, data, 'utf8');

  // Keep newest 20 by lexical order and mtime tie-breaker
  const files = readdirSync(SPIKE_DIR)
    .filter((f) => f.startsWith('statusline-') && f.endsWith('.json'))
    .map((f) => {
      const full = join(SPIKE_DIR, f);
      return { f, mtime: statSync(full).mtimeMs };
    })
    .sort((a, b) => b.f.localeCompare(a.f) || b.mtime - a.mtime);

  for (let i = 20; i < files.length; i++) {
    try {
      unlinkSync(join(SPIKE_DIR, files[i].f));
    } catch (e) {
      console.error(`Warning: Failed to prune ${files[i].f}: ${e.message}`);
    }
  }
}

// Pipe the same payload to the real status line, so capturing never blanks it.
const CLI = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  'packages',
  'cli',
  'dist',
  'index.js'
);
const run = spawnSync(process.execPath, [CLI, 'statusline', ...process.argv.slice(2)], {
  input: data,
  encoding: 'utf8',
  timeout: 2000,
});
const line = run.status === 0 ? run.stdout.trimEnd() : '';
// stderr only: Claude Code draws stdout, so the reason never lands in the status line
if (run.status !== 0) console.error(`tally statusline failed: ${run.error?.message ?? run.stderr}`);
console.log(line || 'spike ok');
process.exit(0);
