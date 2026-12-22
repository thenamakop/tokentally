import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { LiveSnapshot } from 'tokentally-core/browser';
import { describe, expect, it } from 'vitest';
import {
  bandFingerprint,
  createSessionState,
  evaluateThresholdToasts,
  formatBandRows,
  formatSlashReport,
  parseBandModeArg,
  parseLiveJson,
  recordStepUsage,
  recordTurnComplete,
} from './core-logic.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const subFixture = JSON.parse(
  readFileSync(path.join(__dirname, '../../fixtures/statusline-subscription.json'), 'utf8')
) as LiveSnapshot;

describe('plugin mod logic', () => {
  it('separates main and subagent tokens and builds TurnRecord on turn.complete', () => {
    const state = createSessionState('s-1', 'C:/work/demo');
    recordStepUsage(
      state,
      {
        input_tokens: 1000,
        output_tokens: 200,
        cache_read_input_tokens: 300,
        model: 'claude-sonnet-5-5',
      },
      undefined
    );
    recordStepUsage(
      state,
      { input_tokens: 400, output_tokens: 100, model: 'claude-haiku-5-5' },
      'sub-agent-1'
    );
    expect(state.main.input).toBe(1000);
    expect(state.subagent.input).toBe(400);

    const rec = recordTurnComplete(state, {
      durationMs: 4500,
      reason: 'aborted',
      usage: { input_tokens: 500, output_tokens: 100, model: 'claude-sonnet-5-5' },
      nowIso: '2026-06-01T00:00:00Z',
    });
    expect(state.turns).toBe(1);
    expect(state.agentDurationMs).toBe(4500);
    expect(rec.reason).toBe('aborted');
    expect(rec.project).toBe('demo');
    expect(rec.costUsd).not.toBeNull();

    // Gateway turn reports null costUsd
    const gwRec = recordTurnComplete(state, {
      durationMs: 2000,
      usage: { input_tokens: 500, output_tokens: 100, model: 'gemini-3-flash-preview' },
      nowIso: '2026-06-01T00:00:05Z',
    });
    expect(gwRec.gateway).toBe(true);
    expect(gwRec.costUsd).toBeNull();
  });

  it('renders compact, detail, off, missing limits, expired limits, and narrow columns', () => {
    const state = createSessionState('s-2', 'C:/work/demo');
    expect(formatBandRows(state, 100, 1_738_418_400_000)[0][0].text).toBe('5h --  wk --');

    state.live = {
      ...subFixture,
      schemaVersion: 1,
      updatedAt: new Date(1_738_418_000_000).toISOString(),
      modelKind: 'anthropic',
      gateway: false,
    };
    const compact = formatBandRows(state, 120, 1_738_418_400_000);
    expect(compact).toHaveLength(1);
    expect(compact[0].map((s) => s.text).join(' ')).toContain('23%');
    expect(compact[0].map((s) => s.text).join(' ')).toContain('41%');
    expect(compact[0].map((s) => s.text).join(' ')).toContain('↺ 2h00m');
    expect(compact[0].map((s) => s.text).join(' ')).not.toMatch(/↺\S/);

    const narrow = formatBandRows(state, 30, 1_738_418_400_000);
    expect(narrow[0].length).toBeLessThan(compact[0].length);

    state.bandMode = 'detail';
    const detail = formatBandRows(state, 120, 1_738_418_400_000);
    expect(detail).toHaveLength(2);
    expect(detail[1].map((s) => s.text).join(' ')).toContain('as of 6m ago');
    expect(detail[0].map((s) => s.text).join(' ')).not.toMatch(/↺\S/);

    // Fingerprint changes only on real updates
    const fp1 = bandFingerprint(state, 120, 1_738_418_400_000);
    const fp2 = bandFingerprint(state, 120, 1_738_418_400_000);
    expect(fp1).toBe(fp2);

    // Expired limits render 0% reset
    const expired = formatBandRows(state, 120, 1_900_000_000_000);
    expect(expired[0][0].text).toContain('0% ↺ reset');
    expect(expired[0][0].text).not.toMatch(/↺\S/);

    state.bandMode = 'off';
    expect(formatBandRows(state, 120, 1_738_418_400_000)).toEqual([]);
  });

  it('toasts once at 80%, once at 95%, single toast on 70->97 jump, re-arms after resets_at', () => {
    const mkLive = (pct: number, resetsAt: number): LiveSnapshot => ({
      schemaVersion: 1,
      updatedAt: new Date().toISOString(),
      modelKind: 'anthropic',
      gateway: false,
      rate_limits: { five_hour: { used_percentage: pct, resets_at: resetsAt } },
    });

    const r1 = evaluateThresholdToasts({}, mkLive(82, 2000), 1000);
    expect(r1.toasts).toHaveLength(1);
    expect(r1.toasts[0]).toContain('82%');

    const r2 = evaluateThresholdToasts(r1.updated, mkLive(85, 2000), 1100);
    expect(r2.toasts).toHaveLength(0);

    const r3 = evaluateThresholdToasts(r2.updated, mkLive(96, 2000), 1200);
    expect(r3.toasts).toHaveLength(1);
    expect(r3.toasts[0]).toContain('96%');

    // New resets_at re-arms, and jumping straight to 97 emits ONE toast (not two)
    const r4 = evaluateThresholdToasts(r3.updated, mkLive(97, 9000), 2500);
    expect(r4.toasts).toHaveLength(1);
    expect(r4.toasts[0]).toContain('97%');
  });

  it('parses /tally commands, live.json tolerantly, and formats report', () => {
    expect(parseBandModeArg('')).toEqual({ kind: 'report' });
    expect(parseBandModeArg('band detail')).toEqual({ kind: 'band', mode: 'detail' });
    expect(parseBandModeArg('band bad').kind).toBe('error');
    expect(parseLiveJson('{broken')).toBeNull();
    expect(parseLiveJson(null)).toBeNull();

    const state = createSessionState('s-3', 'C:/work/demo');
    const report = formatSlashReport(state);
    expect(report).toContain('TokenTally Session Summary');
    expect(report).toContain('API-equivalent value');
  });
});
