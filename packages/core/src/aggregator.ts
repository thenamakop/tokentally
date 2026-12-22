import { computeCostForResult, priceForModel } from './pricing.js';
import type {
  AgentTime,
  Aggregated,
  BucketKey,
  Cost,
  Pricing,
  Totals,
  TranscriptEntry,
  TurnRecord,
  Usage,
} from './types.js';

export function defaultTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

function localParts(ts: string | Date, timeZone: string): { date: string; hour: number } | null {
  const d = ts instanceof Date ? ts : new Date(ts);
  if (!Number.isFinite(d.getTime())) return null;
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hour12: false,
  }).formatToParts(d);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  const hourRaw = Number(get('hour'));
  const hour = hourRaw === 24 ? 0 : hourRaw;
  return {
    date: `${get('year')}-${get('month')}-${get('day')}`,
    hour,
  };
}

export function toLocalDate(ts: string | Date, timeZone = defaultTimeZone()): string {
  return localParts(ts, timeZone)?.date ?? 'unknown';
}

/**
 * Exact ISO 8601 week calculation (Mon–Sun, week 1 contains Jan 4 / first Thursday).
 */
export function isoWeek(dateStr: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!match) return 'unknown';
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  const thu = new Date(Date.UTC(y, m - 1, d));
  if (!Number.isFinite(thu.getTime())) return 'unknown';
  const isoDay = thu.getUTCDay() || 7; // Mon=1 .. Sun=7
  thu.setUTCDate(thu.getUTCDate() + (4 - isoDay));
  const weekYear = thu.getUTCFullYear();
  const jan1 = new Date(Date.UTC(weekYear, 0, 1));
  const weekNo = Math.ceil(((thu.getTime() - jan1.getTime()) / 86_400_000 + 1) / 7);
  return `${weekYear}-W${String(weekNo).padStart(2, '0')}`;
}

/**
 * Local 5-hour bucket derived from the same instant as `date`.
 * End hour is capped at `24` (so 20:00–23:59 formats as `20-24`, never `20-25`).
 */
export function fiveHourBlock(ts: string | Date, timeZone = defaultTimeZone()): string {
  const parts = localParts(ts, timeZone);
  if (!parts) return 'unknown';
  const start = Math.floor(parts.hour / 5) * 5;
  const end = Math.min(24, start + 5);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${parts.date} ${pad(start)}-${pad(end)}`;
}

export function projectFromPath(
  sourcePath?: string,
  cwd?: string,
  transcriptRoot?: string
): string {
  if (cwd) {
    const parts = cwd.replace(/\\/g, '/').split('/').filter(Boolean);
    const last = parts[parts.length - 1];
    if (last) return last;
  }
  if (sourcePath) {
    const normSrc = sourcePath.replace(/\\/g, '/');
    if (transcriptRoot) {
      const normRoot = transcriptRoot.replace(/\\/g, '/').replace(/\/+$/, '');
      if (normSrc.toLowerCase().startsWith(`${normRoot.toLowerCase()}/`)) {
        const rel = normSrc.slice(normRoot.length + 1);
        const firstSeg = rel.split('/')[0];
        if (firstSeg && !firstSeg.endsWith('.jsonl')) return firstSeg;
      }
    }
    const parts = normSrc.split('/').filter(Boolean);
    if (parts.length >= 2) return parts[parts.length - 2];
  }
  return 'unknown';
}

/**
 * The session a transcript file belongs to: Claude Code names the file after its session, and keeps
 * subagents' files under `<session>/subagents/`.
 */
export function sessionFromPath(sourcePath?: string): string | undefined {
  const parts = (sourcePath ?? '').split(/[\\/]/).filter(Boolean);
  const sub = parts.lastIndexOf('subagents');
  if (sub > 0) return parts[sub - 1];
  return parts[parts.length - 1]?.replace(/\.jsonl$/i, '') || undefined;
}

export function emptyUsage(): Usage {
  return {
    inputTokens: 0,
    outputTokens: 0,
    cacheCreationTokens: 0,
    cacheCreation5mTokens: 0,
    cacheCreation1hTokens: 0,
    cacheReadTokens: 0,
    totalTokens: 0,
  };
}

export function emptyCost(): Cost {
  return {
    inputCost: 0,
    outputCost: 0,
    cacheCreationCost: 0,
    cacheReadCost: 0,
    totalCost: 0,
    currency: 'USD',
    estimated: false,
    unpriced: false,
    excludedGateway: false,
  };
}

export function emptyTime(source: AgentTime['source'] = 'none'): AgentTime {
  return { durationMs: 0, seconds: 0, minutes: 0, source };
}

export function timeFromDurationMs(
  durationMs: number,
  source: AgentTime['source'] = 'api'
): AgentTime {
  const safe = Math.max(0, Math.round(durationMs));
  return {
    durationMs: safe,
    seconds: Math.floor(safe / 1000),
    minutes: Math.floor(safe / 60_000),
    source: safe > 0 || source === 'turns' ? source : 'none',
  };
}

export function addUsage(a: Usage, b: Usage): Usage {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    cacheCreationTokens: a.cacheCreationTokens + b.cacheCreationTokens,
    cacheCreation5mTokens: a.cacheCreation5mTokens + b.cacheCreation5mTokens,
    cacheCreation1hTokens: a.cacheCreation1hTokens + b.cacheCreation1hTokens,
    cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens,
    totalTokens: a.totalTokens + b.totalTokens,
  };
}

export function addCost(a: Cost, b: Cost): Cost {
  return {
    inputCost: a.inputCost + b.inputCost,
    outputCost: a.outputCost + b.outputCost,
    cacheCreationCost: a.cacheCreationCost + b.cacheCreationCost,
    cacheReadCost: a.cacheReadCost + b.cacheReadCost,
    totalCost: a.totalCost + b.totalCost,
    currency: 'USD',
    estimated: a.estimated || b.estimated,
    unpriced: a.unpriced || b.unpriced,
    excludedGateway: a.excludedGateway || b.excludedGateway,
    fast: Boolean(a.fast || b.fast),
  };
}

export function entryUsage(entry: TranscriptEntry): Usage {
  const u = entry.message?.usage;
  const input = u?.input_tokens ?? 0;
  const output = u?.output_tokens ?? 0;
  const c5m = u?.cache_creation?.ephemeral_5m_input_tokens ?? 0;
  const c1h = u?.cache_creation?.ephemeral_1h_input_tokens ?? 0;
  const cacheCreation = u?.cache_creation_input_tokens ?? c5m + c1h;
  const cacheRead = u?.cache_read_input_tokens ?? 0;
  return {
    inputTokens: input,
    outputTokens: output,
    cacheCreationTokens: cacheCreation,
    cacheCreation5mTokens: c5m,
    cacheCreation1hTokens: c1h,
    cacheReadTokens: cacheRead,
    totalTokens: input + output + cacheCreation + cacheRead,
  };
}

export function entryTime(entry: TranscriptEntry): AgentTime {
  const ms = entry.durationMs ?? 0;
  return ms > 0 ? timeFromDurationMs(ms, 'api') : emptyTime('none');
}

export interface AggregateOptions {
  readonly includeGateway?: boolean;
  readonly timeZone?: string;
  readonly transcriptRoot?: string;
}

/**
 * Aggregates transcript entries into per-record rows.
 * Gateway entries are KEPT so their tokens always count; only API-equivalent value is excluded
 * unless `includeGateway: true`.
 */
export function aggregate(
  entries: readonly TranscriptEntry[],
  pricing: Pricing,
  options: AggregateOptions = {}
): Aggregated[] {
  const timeZone = options.timeZone ?? defaultTimeZone();
  const includeGateway = options.includeGateway ?? false;
  const result: Aggregated[] = [];

  for (const entry of entries) {
    const model = entry.message?.model ?? 'unknown';
    const priceResult = priceForModel(pricing, model);
    const usage = entryUsage(entry);
    const cost = computeCostForResult(priceResult, usage, {
      inferenceGeo: entry.message?.usage?.inference_geo,
      speed: entry.message?.usage?.speed,
      includeGateway,
    });
    const time = entryTime(entry);

    const day = entry.timestamp ? toLocalDate(entry.timestamp, timeZone) : 'unknown';
    const week = day !== 'unknown' ? isoWeek(day) : 'unknown';
    const block = entry.timestamp ? fiveHourBlock(entry.timestamp, timeZone) : 'unknown';
    const project = projectFromPath(entry.sourcePath, entry.cwd, options.transcriptRoot);
    // never the row's own id: that would count one session once per message
    const sessionId = entry.sessionId ?? sessionFromPath(entry.sourcePath) ?? 'unknown';

    result.push({
      sessionId,
      project,
      model,
      modelKind: priceResult.modelKind,
      gateway: priceResult.gateway,
      priceStatus: priceResult.status,
      day,
      week,
      fiveHourBlock: block,
      timestamp: entry.timestamp ?? null,
      usage,
      cost,
      time,
      count: 1,
    });
  }

  return result;
}

export function bucketKeyFor(entry: Aggregated, keys: BucketKey): string {
  const parts: string[] = [];
  if (keys.day) parts.push(`day:${entry.day}`);
  if (keys.week) parts.push(`week:${entry.week}`);
  if (keys.session) parts.push(`session:${entry.sessionId}`);
  if (keys.project) parts.push(`project:${entry.project}`);
  if (keys.model) parts.push(`model:${entry.model}`);
  if (keys.fiveHourBlock) parts.push(`block:${entry.fiveHourBlock}`);
  return parts.join('|');
}

export function groupBy(
  entries: readonly Aggregated[],
  keys: BucketKey
): Map<string, Aggregated[]> {
  const map = new Map<string, Aggregated[]>();
  for (const e of entries) {
    const k = bucketKeyFor(e, keys);
    const list = map.get(k);
    if (list) list.push(e);
    else map.set(k, [e]);
  }
  return map;
}

export function mergeAggregatedBuckets(entries: readonly Aggregated[]): Aggregated[] {
  const map = new Map<string, Aggregated>();
  for (const e of entries) {
    const key = [e.day, e.week, e.sessionId, e.project, e.model, e.modelKind, e.fiveHourBlock].join(
      '\u0000'
    );
    const existing = map.get(key);
    if (!existing) {
      map.set(key, e);
      continue;
    }
    const latestTs =
      existing.timestamp && e.timestamp
        ? e.timestamp > existing.timestamp
          ? e.timestamp
          : existing.timestamp
        : (e.timestamp ?? existing.timestamp);
    map.set(key, {
      ...existing,
      timestamp: latestTs,
      usage: addUsage(existing.usage, e.usage),
      cost: addCost(existing.cost, e.cost),
      time: timeFromDurationMs(
        existing.time.durationMs + e.time.durationMs,
        existing.time.source === 'turns' || e.time.source === 'turns'
          ? 'turns'
          : existing.time.durationMs + e.time.durationMs > 0
            ? 'api'
            : 'none'
      ),
      count: existing.count + e.count,
    });
  }
  return Array.from(map.values());
}

export function totalsFor(entries: readonly Aggregated[], skippedLines = 0): Totals {
  let usage = emptyUsage();
  let cost = emptyCost();
  let totalDurationMs = 0;
  let hasApiTime = false;
  let count = 0;
  let gatewayCount = 0;
  const gatewaySessionIds = new Set<string>();
  let syntheticCount = 0;
  let estimatedCount = 0;
  const unpriced = new Set<string>();

  for (const e of entries) {
    usage = addUsage(usage, e.usage);
    cost = addCost(cost, e.cost);
    totalDurationMs += e.time.durationMs;
    if (e.time.durationMs > 0) hasApiTime = true;
    count += e.count;
    if (e.gateway) {
      gatewayCount += e.count;
      gatewaySessionIds.add(e.sessionId);
    }
    if (e.modelKind === 'synthetic') syntheticCount += e.count;
    if (e.cost.estimated) estimatedCount += e.count;
    if (e.cost.unpriced) unpriced.add(e.model);
  }

  return {
    usage,
    cost,
    time: hasApiTime ? timeFromDurationMs(totalDurationMs, 'api') : emptyTime('none'),
    count,
    gatewayCount,
    gatewaySessions: gatewaySessionIds.size,
    syntheticCount,
    estimatedCount,
    unpricedModels: Array.from(unpriced).sort(),
    skippedLines,
  };
}

/**
 * Overrides API duration with summed turn durations from `turns.jsonl` when matching turns exist.
 */
export function applyTurnDurations(totals: Totals, turns: readonly TurnRecord[]): Totals {
  if (turns.length === 0) return totals;
  let sumMs = 0;
  for (const t of turns) {
    if (t.durationMs > 0) sumMs += t.durationMs;
  }
  return {
    ...totals,
    time: timeFromDurationMs(sumMs, 'turns'),
  };
}
