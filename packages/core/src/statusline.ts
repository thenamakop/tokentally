import { classifyModel, isAnthropicModel } from './pricing.js';
import type { LiveSnapshot, RateLimitWindow, RateLimits, StatusLinePayload } from './types.js';

export type ThresholdLevel = 'unknown' | 'ok' | 'warn' | 'crit';

export function effectiveWindow(
  window: RateLimitWindow | undefined,
  nowSec: number
): { usedPercentage: number; resetsAt: number; expired: boolean } | null {
  if (!window || !Number.isFinite(window.used_percentage) || !Number.isFinite(window.resets_at)) {
    return null;
  }
  const expired = window.resets_at <= nowSec;
  return {
    usedPercentage: expired ? 0 : Math.max(0, Math.min(100, window.used_percentage)),
    resetsAt: window.resets_at,
    expired,
  };
}

/**
 * Keeps previous valid windows when incoming payload omits them,
 * and drops any window whose `resets_at` has passed.
 */
export function mergeRateLimits(
  prev: RateLimits | undefined,
  next: RateLimits | undefined,
  nowSec: number
): RateLimits {
  const result: { five_hour?: RateLimitWindow; seven_day?: RateLimitWindow } = {};

  const pick = (wPrev?: RateLimitWindow, wNext?: RateLimitWindow) => {
    if (wNext && wNext.resets_at > nowSec) return wNext;
    if (wPrev && wPrev.resets_at > nowSec) return wPrev;
    return undefined;
  };

  const fh = pick(prev?.five_hour, next?.five_hour);
  if (fh) result.five_hour = fh;
  const sd = pick(prev?.seven_day, next?.seven_day);
  if (sd) result.seven_day = sd;

  return result;
}

export function buildLiveSnapshot(
  payload: StatusLinePayload,
  prev: LiveSnapshot | null,
  nowMs = Date.now()
): LiveSnapshot {
  const nowSec = Math.floor(nowMs / 1000);
  const modelId = payload.model?.id ?? 'unknown';
  const modelKind = classifyModel(modelId);
  const merged = mergeRateLimits(prev?.rate_limits, payload.rate_limits, nowSec);
  const hasMerged = Boolean(merged.five_hour || merged.seven_day);

  return {
    schemaVersion: 1,
    updatedAt: new Date(nowMs).toISOString(),
    session_id: payload.session_id,
    transcript_path: payload.transcript_path,
    cwd: payload.cwd,
    model: payload.model?.id
      ? { id: payload.model.id, display_name: payload.model.display_name }
      : undefined,
    modelKind,
    gateway: modelKind === 'gateway',
    cost: payload.cost,
    context_window: payload.context_window,
    exceeds_200k_tokens: payload.exceeds_200k_tokens,
    rate_limits: hasMerged ? merged : undefined,
  };
}

export function renderBar(pct: number | null, cells = 8): string {
  if (pct === null || !Number.isFinite(pct)) return '░'.repeat(cells);
  const clamped = Math.max(0, Math.min(100, pct));
  const filled = Math.round((clamped / 100) * cells);
  return '▓'.repeat(filled) + '░'.repeat(Math.max(0, cells - filled));
}

export function thresholdLevel(pct: number | null, warnAt = 50, critAt = 80): ThresholdLevel {
  if (pct === null || !Number.isFinite(pct)) return 'unknown';
  if (pct >= critAt) return 'crit';
  if (pct >= warnAt) return 'warn';
  return 'ok';
}

function colorize(text: string, level: ThresholdLevel, useColor: boolean): string {
  if (!useColor || level === 'unknown') return text;
  const code = level === 'crit' ? '\x1b[31m' : level === 'warn' ? '\x1b[33m' : '\x1b[32m';
  return `${code}${text}\x1b[0m`;
}

export function formatTokensCompact(n: number): string {
  const abs = Math.abs(n);
  if (abs >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (abs >= 1_000) return `${(n / 1_000).toFixed(abs >= 100_000 ? 0 : 1).replace(/\.0$/, '')}k`;
  return String(Math.round(n));
}

export function formatUsd(usd: number): string {
  if (usd > 0 && usd < 0.01) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(2)}`;
}

export function formatDurationShort(durationMs: number): string {
  const totalSec = Math.max(0, Math.floor(durationMs / 1000));
  if (totalSec < 60) return `${totalSec}s`;
  const totalMin = Math.floor(totalSec / 60);
  if (totalMin < 60) return `${totalMin}m`;
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return m === 0 ? `${h}h` : `${h}h${String(m).padStart(2, '0')}m`;
}

export function formatCountdown(resetsAtSec: number, nowSec: number, timeZone?: string): string {
  const diffSec = Math.floor(resetsAtSec - nowSec);
  if (diffSec <= 0) return 'reset';
  if (diffSec < 86_400) {
    const h = Math.floor(diffSec / 3600);
    const m = Math.floor((diffSec % 3600) / 60);
    if (h > 0) return `${h}h${String(m).padStart(2, '0')}m`;
    return `${Math.max(1, m)}m`;
  }
  const d = new Date(resetsAtSec * 1000);
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(d);
  const get = (t: string) => fmt.find((p) => p.type === t)?.value ?? '';
  const hh = get('hour') === '24' ? '00' : get('hour');
  return `${get('weekday')} ${hh}:${get('minute')}`;
}

export function formatAge(updatedAtIso: string | undefined, nowMs: number): string {
  if (!updatedAtIso) return 'no reading';
  const ts = new Date(updatedAtIso).getTime();
  if (!Number.isFinite(ts)) return 'unknown age';
  const mins = Math.floor((nowMs - ts) / 60_000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

export function stripAnsi(str: string): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: intentional ANSI escape stripper
  return str.replace(/\x1b\[[0-9;]*m/g, '');
}

export function fitSegments(segments: readonly string[], maxColumns?: number, sep = ' │ '): string {
  if (!maxColumns || maxColumns <= 0) return segments.join(sep);
  const kept = [...segments];
  while (kept.length > 1 && stripAnsi(kept.join(sep)).length > maxColumns) {
    kept.pop();
  }
  return kept.join(sep);
}

export interface FormatStatusLineOptions {
  readonly nowSec?: number;
  readonly useColor?: boolean;
  readonly columns?: number;
  readonly timeZone?: string;
  readonly warnAt?: number;
  readonly critAt?: number;
  readonly includeGatewayCost?: boolean;
}

/**
 * Formats one status line string from the incoming status line payload.
 * When `payload.rate_limits` is omitted, displays `5h --  wk --` (never crashing).
 */
export function formatStatusLine(
  payload: StatusLinePayload | null,
  prevLimits: RateLimits | undefined,
  options: FormatStatusLineOptions = {}
): { readonly line: string; readonly mergedLimits: RateLimits } {
  const nowSec = options.nowSec ?? Math.floor(Date.now() / 1000);
  const useColor = options.useColor ?? true;
  const warnAt = options.warnAt ?? 50;
  const critAt = options.critAt ?? 80;

  const mergedLimits = mergeRateLimits(prevLimits, payload?.rate_limits, nowSec);

  const incoming = payload?.rate_limits;
  const formatWin = (label: string, w: RateLimitWindow | undefined) => {
    const eff = effectiveWindow(w, nowSec);
    if (!eff) return `${label} --`;
    if (eff.expired) return `${label} ${renderBar(0)} 0% ↺ reset`;
    const pct = Math.floor(eff.usedPercentage);
    const bar = renderBar(eff.usedPercentage);
    const cd = formatCountdown(eff.resetsAt, nowSec, options.timeZone);
    const lvl = thresholdLevel(eff.usedPercentage, warnAt, critAt);
    return `${label} ${colorize(`${bar} ${pct}%`, lvl, useColor)} ↺ ${cd}`;
  };

  const segments: string[] = [];
  if (!incoming?.five_hour && !incoming?.seven_day) {
    segments.push('5h --  wk --');
  } else {
    segments.push(formatWin('5h', incoming.five_hour));
    segments.push(formatWin('wk', incoming.seven_day));
  }

  // total_input_tokens is the current context size (last request's input + cache), not a
  // session total, so it gets its own label; ↑/↓ mean session totals on the band only.
  const ctxTok = payload?.context_window?.total_input_tokens ?? 0;
  segments.push(`ctx ${formatTokensCompact(ctxTok)}`);

  const modelId = payload?.model?.id;
  const isGateway = Boolean(modelId && modelId !== '<synthetic>' && !isAnthropicModel(modelId));
  if (isGateway && !options.includeGatewayCost) {
    segments.push('gateway');
  } else {
    segments.push(formatUsd(payload?.cost?.total_cost_usd ?? 0));
  }

  const durationMs = payload?.cost?.total_api_duration_ms ?? payload?.cost?.total_duration_ms ?? 0;
  segments.push(`agent ${formatDurationShort(durationMs)}`);

  const line = fitSegments(segments, options.columns);
  return { line, mergedLimits };
}
