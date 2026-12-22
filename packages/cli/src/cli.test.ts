import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../..');
const cliBin = path.join(repoRoot, 'packages/cli/dist/index.js');
const subFixture = path.join(repoRoot, 'fixtures/statusline-subscription.json');
const gwFixture = path.join(repoRoot, 'fixtures/statusline-gateway.json');

async function runCli(args: string[], opts: { cwd?: string; env?: NodeJS.ProcessEnv } = {}) {
  try {
    const res = await execFileAsync(process.execPath, [cliBin, ...args], {
      cwd: opts.cwd ?? os.tmpdir(),
      env: { ...process.env, ...opts.env },
      encoding: 'utf8',
    });
    return { code: 0, stdout: res.stdout, stderr: res.stderr };
  } catch (err) {
    const e = err as { code?: number; stdout?: string; stderr?: string };
    return { code: e.code ?? 1, stdout: e.stdout ?? '', stderr: e.stderr ?? '' };
  }
}

describe('tally CLI', () => {
  let tmpDir: string;
  let dataDir: string;
  let projectsDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tt-cli-'));
    dataDir = path.join(tmpDir, 'data');
    projectsDir = path.join(tmpDir, 'projects');
    await fs.mkdir(path.join(projectsDir, 'proj-alpha'), { recursive: true });
    await fs.mkdir(path.join(projectsDir, 'proj-beta'), { recursive: true });
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('prints version and help and rejects unknown flags with exit 2', async () => {
    const v = await runCli(['--version']);
    expect(v.code).toBe(0);
    const pkg = await fs.readFile(path.join(repoRoot, 'packages/cli/package.json'), 'utf8');
    expect(v.stdout.trim()).toBe(JSON.parse(pkg).version);

    const h = await runCli(['--help']);
    expect(h.code).toBe(0);
    expect(h.stdout).toContain('statusline');

    const bad = await runCli(['--bogus']);
    expect(bad.code).toBe(2);
  });

  it('renders statusline fixtures from outside the repo, merges live.json, respects NO_COLOR', async () => {
    const first = await runCli(
      ['statusline', '--fixture', subFixture, '--now', '1738418400', '--data-dir', dataDir],
      { env: { NO_COLOR: '1' } }
    );
    expect(first.code).toBe(0);
    expect(first.stdout).toContain('23%');
    expect(first.stdout).toContain('41%');
    expect(first.stdout).not.toContain('\x1b[');

    const live1 = JSON.parse(await fs.readFile(path.join(dataDir, 'live.json'), 'utf8'));
    expect(live1.rate_limits.five_hour.used_percentage).toBe(23.5);
    expect(live1.rate_limits.seven_day.used_percentage).toBe(41.2);

    // Gateway fixture omits rate_limits: displays 5h --  wk -- and preserves prior windows in live.json
    const second = await runCli(
      ['statusline', '--fixture', gwFixture, '--now', '1738418500', '--data-dir', dataDir],
      { env: { NO_COLOR: '1' } }
    );
    expect(second.code).toBe(0);
    expect(second.stdout).toContain('5h --  wk --');
    expect(second.stdout).toContain('gateway');

    const live2 = JSON.parse(await fs.readFile(path.join(dataDir, 'live.json'), 'utf8'));
    expect(live2.rate_limits.five_hour.used_percentage).toBe(23.5);
    expect(live2.rate_limits.seven_day.used_percentage).toBe(41.2);

    // Deleting live.json does not break statusline
    await fs.rm(path.join(dataDir, 'live.json'));
    const third = await runCli(['statusline', '--fixture', gwFixture, '--data-dir', dataDir], {
      env: { NO_COLOR: '1' },
    });
    expect(third.code).toBe(0);
    expect(third.stdout).toContain('5h --  wk --');

    // Invalid fixture/stdin flag error
    const badFlag = await runCli(['statusline', '--columns', '0', '--data-dir', dataDir]);
    expect(badFlag.code).toBe(2);
  });

  it('renders the live fixture rebuilt from live.json (ids and paths redacted)', async () => {
    const liveFixture = path.join(repoRoot, 'fixtures/statusline-live-redacted.json');
    const { rate_limits: limits } = JSON.parse(await fs.readFile(liveFixture, 'utf8'));
    const res = await runCli(
      [
        'statusline',
        '--fixture',
        liveFixture,
        '--now',
        String(limits.five_hour.resets_at - 3600),
        '--data-dir',
        dataDir,
      ],
      { env: { NO_COLOR: '1' } }
    );
    expect(res.code).toBe(0);
    expect(res.stdout).toMatch(new RegExp(`5h \\S+ ${limits.five_hour.used_percentage}% ↺ 1h00m`));
    expect(res.stdout).toMatch(new RegExp(`wk \\S+ ${limits.seven_day.used_percentage}% ↺`));
  });

  it('reports today, week, session --latest, projects --top, doctor, and incremental reuse', async () => {
    const nowIso = new Date().toISOString();
    const s1 = path.join(projectsDir, 'proj-alpha', 's1.jsonl');
    const s2 = path.join(projectsDir, 'proj-beta', 's2.jsonl');

    const row1 = JSON.stringify({
      uuid: 'u1',
      type: 'assistant',
      sessionId: 'sess-alpha-001',
      requestId: 'r1',
      timestamp: nowIso,
      durationMs: 12_000,
      cwd: 'C:/work/proj-alpha',
      message: {
        id: 'm1',
        model: 'claude-sonnet-5-5',
        usage: { input_tokens: 1000, output_tokens: 500, cache_read_input_tokens: 200 },
      },
    });
    const row2 = JSON.stringify({
      uuid: 'u2',
      type: 'assistant',
      sessionId: 'sess-gw-002',
      requestId: 'r2',
      timestamp: nowIso,
      durationMs: 8_000,
      cwd: 'C:/work/proj-beta',
      message: {
        id: 'm2',
        model: 'gemini-3-flash-preview',
        usage: { input_tokens: 5000, output_tokens: 1000 },
      },
    });
    await fs.writeFile(s1, `${row1}\n${row1}\nnot-json\n`, 'utf8');
    await fs.writeFile(s2, `${row2}\n`, 'utf8');

    const today1 = await runCli([
      'today',
      '--json',
      '--transcripts',
      projectsDir,
      '--data-dir',
      dataDir,
    ]);
    expect(today1.code).toBe(0);
    const t1 = JSON.parse(today1.stdout);
    expect(t1.filesScanned).toBe(2);
    expect(t1.totals.usage.totalTokens).toBe(7700); // deduped + gateway tokens kept
    expect(t1.totals.gatewaySessions).toBe(1);
    expect(t1.totals.skippedLines).toBe(1);
    expect(t1.totals.cost.totalCost).toBeGreaterThan(0);

    // Warm run reuses index.json without re-scanning
    const today2 = await runCli([
      'today',
      '--json',
      '--transcripts',
      projectsDir,
      '--data-dir',
      dataDir,
    ]);
    const t2 = JSON.parse(today2.stdout);
    expect(t2.filesScanned).toBe(0);
    expect(t2.filesReused).toBe(2);

    // Human-readable output says API-equivalent value (never Cost:)
    const todayTxt = await runCli(['today', '--transcripts', projectsDir, '--data-dir', dataDir]);
    expect(todayTxt.stdout).toContain('API-equivalent value:');

    const weekRes = await runCli([
      'week',
      '--json',
      '--transcripts',
      projectsDir,
      '--data-dir',
      dataDir,
    ]);
    expect(weekRes.code).toBe(0);
    expect(JSON.parse(weekRes.stdout).totals.usage.totalTokens).toBe(7700);

    const latest = await runCli([
      'session',
      '--latest',
      '--json',
      '--transcripts',
      projectsDir,
      '--data-dir',
      dataDir,
    ]);
    expect(latest.code).toBe(0);
    expect(JSON.parse(latest.stdout).totals.usage.totalTokens).toBeGreaterThan(0);

    // without an id or a flag it's the latest session too
    const bare = await runCli([
      'session',
      '--json',
      '--transcripts',
      projectsDir,
      '--data-dir',
      dataDir,
    ]);
    expect(bare.code).toBe(0);
    expect(bare.stdout).toBe(latest.stdout);

    const badTop = await runCli([
      'projects',
      '--top',
      'abc',
      '--transcripts',
      projectsDir,
      '--data-dir',
      dataDir,
    ]);
    expect(badTop.code).toBe(2);

    const proj = await runCli([
      'projects',
      '--top',
      '1',
      '--json',
      '--transcripts',
      projectsDir,
      '--data-dir',
      dataDir,
    ]);
    expect(proj.code).toBe(0);
    const ranked = JSON.parse(proj.stdout);
    expect(ranked).toHaveLength(1);
    expect(ranked[0].project).toBe('proj-beta'); // 6000 > 1700

    const doc = await runCli([
      'doctor',
      '--json',
      '--transcripts',
      projectsDir,
      '--data-dir',
      dataDir,
    ]);
    expect(doc.code).toBe(0);
    const dJson = JSON.parse(doc.stdout);
    expect(dJson.gatewayDetected).toBe(true);
    expect(dJson.gatewayModels).toContain('gemini-3-flash-preview');
    expect(dJson.skippedMalformed).toBe(1);

    // Unreadable transcript root must fail doctor non-zero
    const badDoc = await runCli([
      'doctor',
      '--json',
      '--transcripts',
      path.join(tmpDir, 'nope'),
      '--data-dir',
      dataDir,
    ]);
    expect(badDoc.code).toBe(1);
    expect(JSON.parse(badDoc.stdout).walkErrors).toHaveLength(1);
  });
});
