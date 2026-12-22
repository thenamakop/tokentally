import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  Store,
  defaultDataDir,
  defaultTranscriptRoot,
  loadDefaultPricing,
  loadPricing,
  loadPricingWithHash,
  writeAtomic,
} from './store.js';
import type { IndexState, TurnRecord } from './types.js';

describe('Store', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tt-store-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
    Reflect.deleteProperty(process.env, 'TOKENTALLY_DATA_DIR');
    Reflect.deleteProperty(process.env, 'CLAUDE_PROJECTS_DIR');
  });

  it('respects env overrides for default dirs and loads bundled pricing with hash', async () => {
    process.env.TOKENTALLY_DATA_DIR = tmpDir;
    process.env.CLAUDE_PROJECTS_DIR = path.join(tmpDir, 'projects');
    expect(defaultDataDir()).toBe(tmpDir);
    expect(defaultTranscriptRoot()).toBe(path.join(tmpDir, 'projects'));

    const loaded = await loadDefaultPricing();
    expect(loaded.hash).toMatch(/^[a-f0-9]{64}$/);
    const reloaded = await loadPricing(loaded.path);
    const rehashed = await loadPricingWithHash(loaded.path);
    expect(reloaded.asOf).toBe(loaded.pricing.asOf);
    expect(rehashed.hash).toBe(loaded.hash);
  });

  it('writes and merges LiveSnapshot atomically, preserving valid windows and dropping expired ones', async () => {
    const store = new Store({ dataDir: tmpDir });
    expect(await store.readLive()).toBeNull();

    const first = await store.mergeAndWriteLive(
      {
        session_id: 's1',
        model: { id: 'claude-opus-5-5', display_name: 'Opus' },
        rate_limits: {
          five_hour: { used_percentage: 23.5, resets_at: 2_000_000_000 },
          seven_day: { used_percentage: 41.2, resets_at: 2_000_100_000 },
        },
      },
      1_999_990_000_000
    );
    expect(first.schemaVersion).toBe(1);
    expect(first.gateway).toBe(false);
    expect(first.rate_limits?.five_hour?.used_percentage).toBe(23.5);

    // Gateway update without rate_limits keeps prior valid windows
    const second = await store.mergeAndWriteLive(
      {
        session_id: 's2',
        model: { id: 'gemini-3-flash-preview' },
      },
      1_999_995_000_000
    );
    expect(second.gateway).toBe(true);
    expect(second.rate_limits?.five_hour?.used_percentage).toBe(23.5);
    expect(second.rate_limits?.seven_day?.used_percentage).toBe(41.2);

    // After five_hour expires, only seven_day remains
    const third = await store.mergeAndWriteLive({ session_id: 's3' }, 2_000_050_000_000);
    expect(third.rate_limits?.five_hour).toBeUndefined();
    expect(third.rate_limits?.seven_day?.used_percentage).toBe(41.2);

    // No orphaned .tmp files
    const entries = await fs.readdir(tmpDir);
    expect(entries.filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });

  it('handles concurrent atomic writes without corruption', async () => {
    const target = path.join(tmpDir, 'concurrent.json');
    await Promise.all(
      Array.from({ length: 12 }, (_, i) => writeAtomic(target, JSON.stringify({ n: i })))
    );
    const parsed = JSON.parse(await fs.readFile(target, 'utf8')) as { n: number };
    expect(parsed.n).toBeGreaterThanOrEqual(0);
    expect(parsed.n).toBeLessThan(12);
    const entries = await fs.readdir(tmpDir);
    expect(entries.filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });

  it('appends turns, validates required fields, and reads tolerantly skipping corrupt lines', async () => {
    const store = new Store({ dataDir: tmpDir });
    expect(await store.readTurns()).toEqual({ turns: [], skippedMalformed: 0 });

    const turn: TurnRecord = {
      schemaVersion: 1,
      timestamp: '2026-06-01T06:00:00Z',
      session_id: 's1',
      project: 'proj',
      model: 'claude-sonnet-5-5',
      modelKind: 'anthropic',
      gateway: false,
      isSubagent: false,
      durationMs: 4200,
      usage: { inputTokens: 100, outputTokens: 20, cacheCreationTokens: 0, cacheReadTokens: 0 },
      costUsd: 0.0004,
      estimated: false,
    };
    await store.appendTurn(turn);
    await fs.appendFile(store.turnsPath, 'not-json\n{"incomplete":true}\n\n', 'utf8');

    const { turns, skippedMalformed } = await store.readTurns();
    expect(turns).toHaveLength(1);
    expect(turns[0].durationMs).toBe(4200);
    expect(skippedMalformed).toBe(2);

    await expect(store.appendTurn({ ...turn, session_id: '' })).rejects.toThrow(
      'Invalid turn record'
    );
  });

  it('reads/writes index.json and invalidates on schema/hash/timezone mismatch', async () => {
    const store = new Store({ dataDir: tmpDir });
    expect(await store.readIndex('h1', 'Asia/Kolkata')).toBeNull();

    const idx: IndexState = {
      schemaVersion: 1,
      pricingHash: 'h1',
      timeZone: 'Asia/Kolkata',
      files: {},
    };
    await store.writeIndex(idx);
    expect(await store.readIndex('h1', 'Asia/Kolkata')).toEqual(idx);
    expect(await store.readIndex('h2', 'Asia/Kolkata')).toBeNull();
    expect(await store.readIndex('h1', 'UTC')).toBeNull();

    await fs.writeFile(store.indexPath, '{"schemaVersion":99}', 'utf8');
    expect(await store.readIndex('h1', 'Asia/Kolkata')).toBeNull();
  });
});
