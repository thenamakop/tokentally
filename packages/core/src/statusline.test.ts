import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  buildLiveSnapshot,
  effectiveWindow,
  fitSegments,
  formatAge,
  formatCountdown,
  formatDurationShort,
  formatStatusLine,
  formatTokensCompact,
  formatUsd,
  renderBar,
  stripAnsi,
  thresholdLevel,
} from './statusline.js';
import type { StatusLinePayload } from './types.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const subFixture = JSON.parse(
  readFileSync(path.join(__dirname, '../../../fixtures/statusline-subscription.json'), 'utf8')
) as StatusLinePayload;
const gwFixture = JSON.parse(
  readFileSync(path.join(__dirname, '../../../fixtures/statusline-gateway.json'), 'utf8')
) as StatusLinePayload;

describe('statusline', () => {
  it('formats Appendix A subscription fixture with 23% and 41% before resets_at', () => {
    const { line, mergedLimits } = formatStatusLine(subFixture, undefined, {
      nowSec: 1_738_418_400,
      useColor: false,
      timeZone: 'Asia/Kolkata',
    });
    expect(line).toContain('5h');
    expect(line).toContain('23%');
    expect(line).toContain('41%');
    expect(line).toContain('↺ 2h00m');
    expect(line).not.toMatch(/↺\S/); // the arrow draws wide and needs the space
    expect(line).toContain('ctx 15.5k');
    expect(line).not.toMatch(/[↑↓]/);
    expect(line).toContain('$0.01');
    expect(line).toContain('agent 2s');
    expect(mergedLimits.five_hour?.used_percentage).toBe(23.5);
    expect(mergedLimits.seven_day?.used_percentage).toBe(41.2);
  });

  it('shows 5h --  wk -- and gateway when rate_limits absent while keeping prev limits', () => {
    const { line, mergedLimits } = formatStatusLine(gwFixture, subFixture.rate_limits, {
      nowSec: 1_738_418_400,
      useColor: false,
    });
    expect(line).toContain('5h --  wk --');
    expect(line).toContain('gateway');
    expect(mergedLimits.five_hour?.used_percentage).toBe(23.5);
    expect(mergedLimits.seven_day?.used_percentage).toBe(41.2);
  });

  it('handles colors, NO_COLOR, expired windows, and column truncation', () => {
    const colored = formatStatusLine(
      {
        rate_limits: {
          five_hour: { used_percentage: 85, resets_at: 2_000_000_000 },
          seven_day: { used_percentage: 60, resets_at: 2_000_000_000 },
        },
        cost: { total_cost_usd: 4.12, total_api_duration_ms: 38 * 60_000 },
      },
      undefined,
      { nowSec: 1_999_990_000, useColor: true, columns: 48 }
    );
    expect(colored.line).toContain('\x1b[31m');
    expect(stripAnsi(colored.line).length).toBeLessThanOrEqual(48);

    const expired = formatStatusLine(subFixture, undefined, {
      nowSec: 1_900_000_000,
      useColor: false,
    });
    expect(expired.line).toContain('0% ↺ reset');
    expect(expired.line).not.toMatch(/↺\S/);
    expect(expired.mergedLimits.five_hour).toBeUndefined();
  });

  it('labels the payload context size ctx, never ↑/↓ (redacted live capture, Claude Code 2.1.353)', () => {
    // From a captured .spike payload: numbers and model id only. Per the status line docs,
    // total_input_tokens = input + cache_creation + cache_read of the latest request (434,272 =
    // 2 + 2,068 + 432,202) and total_output_tokens is that request's output: not session totals.
    const captured: StatusLinePayload = {
      model: { id: 'claude-opus-5-5' },
      cost: { total_cost_usd: 16.06377113000001, total_api_duration_ms: 1_509_870 },
      context_window: {
        total_input_tokens: 434_272,
        total_output_tokens: 5_423,
        used_percentage: 43,
        current_usage: {
          input_tokens: 2,
          output_tokens: 5_423,
          cache_creation_input_tokens: 2_068,
          cache_read_input_tokens: 432_202,
        },
      },
      rate_limits: {
        five_hour: { used_percentage: 59, resets_at: 1_797_870_600 },
        seven_day: { used_percentage: 34, resets_at: 1_798_408_800 },
      },
    };
    const { line } = formatStatusLine(captured, undefined, {
      nowSec: Math.floor(Date.parse('2026-12-21T13:44:36Z') / 1000),
      useColor: false,
      timeZone: 'Asia/Kolkata',
    });
    expect(line).toContain('│ ctx 434k │');
    expect(line).not.toMatch(/[↑↓]/);
    expect(line).not.toContain('5.4k');
    expect(line).toContain('59%');
    expect(line).toContain('34%');
    expect(line).toContain('$16.06');
  });

  it('formats helper primitives cleanly', () => {
    expect(renderBar(null)).toBe('░░░░░░░░');
    expect(thresholdLevel(null)).toBe('unknown');
    expect(thresholdLevel(20)).toBe('ok');
    expect(thresholdLevel(50)).toBe('warn');
    expect(thresholdLevel(80)).toBe('crit');
    expect(formatTokensCompact(1_200_000)).toBe('1.2M');
    expect(formatTokensCompact(150_000)).toBe('150k');
    expect(formatTokensCompact(420)).toBe('420');
    expect(formatUsd(0.0042)).toBe('$0.0042');
    expect(formatUsd(4.12)).toBe('$4.12');
    expect(formatDurationShort(3_600_000)).toBe('1h');
    expect(formatDurationShort(3_900_000)).toBe('1h05m');
    expect(formatCountdown(100, 200)).toBe('reset');
    expect(formatCountdown(2_000, 1_000)).toBe('16m');
    expect(formatAge(undefined, 1000)).toBe('no reading');
    expect(formatAge('bad', 1000)).toBe('unknown age');
    expect(formatAge(new Date(1_000).toISOString(), 10_000)).toBe('just now');
    expect(formatAge(new Date(0).toISOString(), 3 * 60_000)).toBe('3m ago');
    expect(formatAge(new Date(0).toISOString(), 2 * 3600_000)).toBe('2h ago');
    expect(formatAge(new Date(0).toISOString(), 2 * 86_400_000)).toBe('2d ago');
    expect(fitSegments(['a', 'bb', 'ccc'], 5, ' | ')).toBe('a');
    expect(effectiveWindow(undefined, 100)).toBeNull();
    expect(buildLiveSnapshot({}, null, 1000).modelKind).toBe('gateway');
  });
});
