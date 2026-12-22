import { beforeAll, describe, expect, it } from 'vitest';
import {
  addCost,
  addUsage,
  aggregate,
  applyTurnDurations,
  bucketKeyFor,
  emptyCost,
  emptyTime,
  emptyUsage,
  fiveHourBlock,
  groupBy,
  isoWeek,
  mergeAggregatedBuckets,
  projectFromPath,
  toLocalDate,
  totalsFor,
} from './aggregator.js';
import { loadDefaultPricing } from './store.js';
import type { Pricing, TranscriptEntry, TurnRecord } from './types.js';

describe('aggregator', () => {
  let pricing: Pricing;

  beforeAll(async () => {
    pricing = (await loadDefaultPricing()).pricing;
  });

  it('handles non-UTC midnight rollover and invalid timestamps', () => {
    expect(toLocalDate('2026-06-01T19:00:00Z', 'Asia/Kolkata')).toBe('2026-06-02');
    expect(toLocalDate('2026-06-01T18:00:00Z', 'Asia/Kolkata')).toBe('2026-06-01');
    expect(toLocalDate('invalid-date', 'Asia/Kolkata')).toBe('unknown');
  });

  it('computes exact ISO 8601 weeks at year boundaries', () => {
    expect(isoWeek('2024-12-30')).toBe('2025-W01');
    expect(isoWeek('2025-01-01')).toBe('2025-W01');
    expect(isoWeek('2025-12-29')).toBe('2026-W01');
    expect(isoWeek('2026-01-01')).toBe('2026-W01');
    expect(isoWeek('2026-12-31')).toBe('2026-W53');
    expect(isoWeek('2027-01-01')).toBe('2026-W53');
    expect(isoWeek('2027-01-04')).toBe('2027-W01');
    expect(isoWeek('bad')).toBe('unknown');
  });

  it('caps fiveHourBlock end hour at 24 and handles rollover', () => {
    expect(fiveHourBlock('2026-06-01T17:30:00Z', 'Asia/Kolkata')).toBe('2026-06-01 20-24');
    expect(fiveHourBlock('2026-05-31T19:00:00Z', 'Asia/Kolkata')).toBe('2026-06-01 00-05');
    expect(fiveHourBlock('2026-06-01T02:00:00Z', 'Asia/Kolkata')).toBe('2026-06-01 05-10');
    expect(fiveHourBlock('bad', 'Asia/Kolkata')).toBe('unknown');
  });

  it('derives project name from cwd, transcriptRoot folder, or parent folder', () => {
    expect(projectFromPath(undefined, 'C:\\Projects\\my-app')).toBe('my-app');
    expect(
      projectFromPath(
        'C:/Users/demo/.claude/projects/repo-folder/sess.jsonl',
        undefined,
        'C:/Users/demo/.claude/projects'
      )
    ).toBe('repo-folder');
    expect(projectFromPath('/home/u/.claude/projects/fallback-proj/s.jsonl')).toBe('fallback-proj');
    expect(projectFromPath()).toBe('unknown');
  });

  it('counts rows without a sessionId once per transcript, not once per message', () => {
    const row = (uuid: string, sourcePath: string): TranscriptEntry => ({
      uuid,
      timestamp: '2026-06-01T06:00:00Z',
      sourcePath,
      message: { id: uuid, model: 'gemini-3-flash-preview', usage: { input_tokens: 1 } },
    });
    const rows = [
      row('u1', 'C:\\t\\app\\s1.jsonl'),
      row('u2', 'C:\\t\\app\\s1.jsonl'),
      row('u3', '/t/app/s1/subagents/agent-a.jsonl'),
      row('u4', '/t/app/s2.jsonl'),
    ];
    expect(totalsFor(aggregate(rows, pricing)).gatewaySessions).toBe(2);
  });

  it('keeps gateway tokens while excluding gateway cost by default and separating synthetic', () => {
    const entries: TranscriptEntry[] = [
      {
        id: 'a1',
        sessionId: 's-claude',
        timestamp: '2026-06-01T06:00:00Z',
        cwd: 'C:/Projects/app',
        durationMs: 59_000,
        message: {
          model: 'claude-sonnet-5-5',
          usage: {
            input_tokens: 1000,
            output_tokens: 500,
            cache_creation_input_tokens: 200,
            cache_read_input_tokens: 300,
          },
        },
      },
      {
        id: 'a2',
        sessionId: 's-gw',
        timestamp: '2026-06-01T06:01:00Z',
        cwd: 'C:/Projects/app',
        durationMs: 59_000,
        message: {
          model: 'gemini-3-flash-preview',
          usage: { input_tokens: 4000, output_tokens: 1000 },
        },
      },
      {
        id: 'a3',
        sessionId: 's-gw',
        timestamp: '2026-06-01T06:02:00Z',
        message: {
          model: 'gemini-3-flash-preview',
          usage: { input_tokens: 500, output_tokens: 100 },
        },
      },
      {
        id: 'a4',
        sessionId: 's-syn',
        message: {
          model: '<synthetic>',
          usage: { input_tokens: 100, output_tokens: 0 },
        },
      },
    ];

    const agg = aggregate(entries, pricing, { timeZone: 'Asia/Kolkata' });
    expect(agg).toHaveLength(4);
    const totals = totalsFor(agg, 2);
    expect(totals.usage.totalTokens).toBe(7700);
    expect(totals.gatewayCount).toBe(2);
    expect(totals.gatewaySessions).toBe(1);
    expect(totals.syntheticCount).toBe(1);
    expect(totals.skippedLines).toBe(2);
    expect(totals.time.durationMs).toBe(118_000);
    expect(totals.time.seconds).toBe(118);
    expect(totals.time.minutes).toBe(1);
    expect(totals.cost.totalCost).toBeGreaterThan(0);

    const grouped = groupBy(agg, { project: true, model: true });
    expect(grouped.size).toBeGreaterThan(0);
    expect(
      bucketKeyFor(agg[0], { day: true, week: true, session: true, fiveHourBlock: true })
    ).toContain('day:2026-06-01');

    const merged = mergeAggregatedBuckets([...agg, agg[1]]);
    expect(merged.length).toBeLessThanOrEqual(agg.length);
  });

  it('sums sub-second durations without losing precision and applies turn overrides', () => {
    const entries: TranscriptEntry[] = Array.from({ length: 10 }, (_, i) => ({
      id: `id-${i}`,
      timestamp: '2026-06-01T06:00:00Z',
      durationMs: 787,
      message: { model: 'claude-haiku-5-5', usage: { input_tokens: 10, output_tokens: 1 } },
    }));
    const totals = totalsFor(aggregate(entries, pricing, { timeZone: 'Asia/Kolkata' }));
    expect(totals.time.durationMs).toBe(7870);
    expect(totals.time.seconds).toBe(7);

    const turns: TurnRecord[] = [
      {
        schemaVersion: 1,
        timestamp: '2026-06-01T06:00:00Z',
        session_id: 's1',
        project: 'p1',
        model: 'claude-haiku-5-5',
        modelKind: 'anthropic',
        gateway: false,
        isSubagent: false,
        durationMs: 125_000,
        usage: { inputTokens: 10, outputTokens: 1, cacheCreationTokens: 0, cacheReadTokens: 0 },
        costUsd: 0.001,
        estimated: false,
      },
    ];
    const overridden = applyTurnDurations(totals, turns);
    expect(overridden.time.source).toBe('turns');
    expect(overridden.time.seconds).toBe(125);
    expect(overridden.time.minutes).toBe(2);
    expect(applyTurnDurations(totals, [])).toBe(totals);
  });

  it('provides clean empty and add helpers', () => {
    expect(addUsage(emptyUsage(), emptyUsage()).totalTokens).toBe(0);
    expect(addCost(emptyCost(), emptyCost()).totalCost).toBe(0);
    expect(emptyTime().durationMs).toBe(0);
  });
});
