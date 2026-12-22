import {
  type LiveSnapshot,
  type Pricing,
  type RateLimitWindow,
  type TurnRecord,
  classifyModel,
  computeCostForResult,
  effectiveWindow,
  fitSegments,
  formatAge,
  formatCountdown,
  formatDurationShort,
  formatTokensCompact,
  formatUsd,
  priceForModel,
  projectFromPath,
  renderBar,
  thresholdLevel,
} from 'tokentally-core/browser';
import pricesJson from '../../packages/core/prices.json';

export type BandMode = 'compact' | 'detail' | 'off';

export interface TokenBucket {
  input: number;
  output: number;
  cacheCreate: number;
  cacheRead: number;
}

export interface WindowToastState {
  resetsAt: number;
  fired80: boolean;
  fired95: boolean;
}

export interface ToastMemory {
  five_hour?: WindowToastState;
  seven_day?: WindowToastState;
}

export interface SessionTrackerState {
  sessionId: string;
  cwd: string;
  main: TokenBucket;
  subagent: TokenBucket;
  turns: number;
  agentDurationMs: number;
  lastTurnCostUsd: number | null;
  lastModel: string;
  lastGateway: boolean;
  sessionCostUsd: number;
  live: LiveSnapshot | null;
  bandMode: BandMode;
  toastsFired: ToastMemory;
}

const PRICING = pricesJson as unknown as Pricing;

export function emptyBucket(): TokenBucket {
  return { input: 0, output: 0, cacheCreate: 0, cacheRead: 0 };
}

export function createSessionState(sessionId = 'session', cwd = ''): SessionTrackerState {
  return {
    sessionId,
    cwd,
    main: emptyBucket(),
    subagent: emptyBucket(),
    turns: 0,
    agentDurationMs: 0,
    lastTurnCostUsd: null,
    lastModel: 'unknown',
    lastGateway: false,
    sessionCostUsd: 0,
    live: null,
    bandMode: 'compact',
    toastsFired: {},
  };
}

export interface UsageLike {
  input_tokens?: number;
  output_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_read_input_tokens?: number;
  ephemeral_5m_input_tokens?: number;
  ephemeral_1h_input_tokens?: number;
  model?: string;
}

export function recordStepUsage(
  state: SessionTrackerState,
  usage: UsageLike | undefined,
  agentId: string | undefined,
  modelOverride?: string
): void {
  if (!usage) return;
  const target = agentId ? state.subagent : state.main;
  const inp = usage.input_tokens ?? 0;
  const out = usage.output_tokens ?? 0;
  const c5m = usage.ephemeral_5m_input_tokens ?? 0;
  const c1h = usage.ephemeral_1h_input_tokens ?? 0;
  const cc = usage.cache_creation_input_tokens ?? c5m + c1h;
  const cr = usage.cache_read_input_tokens ?? 0;

  target.input += inp;
  target.output += out;
  target.cacheCreate += cc;
  target.cacheRead += cr;

  const model = modelOverride ?? usage.model ?? state.lastModel;
  state.lastModel = model;
  const pr = priceForModel(PRICING, model);
  state.lastGateway = pr.gateway;

  const cost = computeCostForResult(pr, {
    inputTokens: inp,
    outputTokens: out,
    cacheCreationTokens: cc,
    cacheCreation5mTokens: c5m,
    cacheCreation1hTokens: c1h,
    cacheReadTokens: cr,
    totalTokens: inp + out + cc + cr,
  });
  if (!cost.excludedGateway && !cost.unpriced && pr.modelKind !== 'synthetic') {
    state.sessionCostUsd += cost.totalCost;
  }
}

export function recordTurnComplete(
  state: SessionTrackerState,
  input: {
    durationMs?: number;
    usage?: UsageLike;
    reason?: string;
    sessionId?: string;
    cwd?: string;
    agentId?: string;
    nowIso?: string;
  }
): TurnRecord {
  if (input.sessionId) state.sessionId = input.sessionId;
  if (input.cwd) state.cwd = input.cwd;
  state.turns += 1;

  const durationMs = Math.max(0, Math.round(input.durationMs ?? 0));
  state.agentDurationMs += durationMs;

  const u = input.usage;
  const inp = u?.input_tokens ?? 0;
  const out = u?.output_tokens ?? 0;
  const c5m = u?.ephemeral_5m_input_tokens ?? 0;
  const c1h = u?.ephemeral_1h_input_tokens ?? 0;
  const cc = u?.cache_creation_input_tokens ?? c5m + c1h;
  const cr = u?.cache_read_input_tokens ?? 0;

  const model = u?.model ?? state.lastModel;
  const modelKind = classifyModel(model);
  const pr = priceForModel(PRICING, model);
  const cost = computeCostForResult(pr, {
    inputTokens: inp,
    outputTokens: out,
    cacheCreationTokens: cc,
    cacheCreation5mTokens: c5m,
    cacheCreation1hTokens: c1h,
    cacheReadTokens: cr,
    totalTokens: inp + out + cc + cr,
  });

  state.lastModel = model;
  state.lastGateway = modelKind === 'gateway';
  state.lastTurnCostUsd =
    cost.excludedGateway || cost.unpriced || modelKind === 'synthetic' ? null : cost.totalCost;

  return {
    schemaVersion: 1,
    timestamp: input.nowIso ?? new Date().toISOString(),
    session_id: state.sessionId,
    project: projectFromPath(undefined, state.cwd || undefined),
    model,
    modelKind,
    gateway: modelKind === 'gateway',
    isSubagent: Boolean(input.agentId),
    agentId: input.agentId,
    reason: input.reason,
    durationMs,
    usage: {
      inputTokens: inp,
      outputTokens: out,
      cacheCreationTokens: cc,
      cacheReadTokens: cr,
    },
    costUsd: state.lastTurnCostUsd,
    estimated: cost.estimated,
  };
}

export function parseLiveJson(raw: string | null | undefined): LiveSnapshot | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as LiveSnapshot;
    if (!parsed || typeof parsed !== 'object') return null;
    return parsed;
  } catch {
    return null;
  }
}

export function evaluateThresholdToasts(
  memory: ToastMemory,
  live: LiveSnapshot | null,
  nowSec: number
): { toasts: string[]; updated: ToastMemory; changed: boolean } {
  const toasts: string[] = [];
  const next: ToastMemory = { ...memory };
  let changed = false;

  const check = (
    key: 'five_hour' | 'seven_day',
    label: string,
    win: RateLimitWindow | undefined
  ) => {
    const eff = effectiveWindow(win, nowSec);
    if (!eff) return;

    let entry = next[key];
    if (!entry || entry.resetsAt !== eff.resetsAt) {
      entry = { resetsAt: eff.resetsAt, fired80: false, fired95: false };
      next[key] = entry;
      changed = true;
    }

    if (eff.expired) return;

    const pct = Math.floor(eff.usedPercentage);
    const cd = formatCountdown(eff.resetsAt, nowSec);

    if (eff.usedPercentage >= 95 && !entry.fired95) {
      toasts.push(`TokenTally: ${label} hit ${pct}% (resets in ${cd})`);
      entry.fired80 = true;
      entry.fired95 = true;
      changed = true;
    } else if (eff.usedPercentage >= 80 && !entry.fired80) {
      toasts.push(`TokenTally: ${label} hit ${pct}% (resets in ${cd})`);
      entry.fired80 = true;
      changed = true;
    }
  };

  check('five_hour', '5-hour limit', live?.rate_limits?.five_hour);
  check('seven_day', 'weekly limit', live?.rate_limits?.seven_day);

  return { toasts, updated: next, changed };
}

export function totalTokens(b: TokenBucket): number {
  return b.input + b.output + b.cacheCreate + b.cacheRead;
}

export interface BandRowSegment {
  readonly text: string;
  readonly color?: 'green' | 'yellow' | 'red' | 'cyan' | 'gray';
}

function levelColor(pct: number | null): 'green' | 'yellow' | 'red' | undefined {
  const lvl = thresholdLevel(pct);
  if (lvl === 'crit') return 'red';
  if (lvl === 'warn') return 'yellow';
  if (lvl === 'ok') return 'green';
  return undefined;
}

export function formatBandRows(
  state: SessionTrackerState,
  bodyColumns: number,
  nowMs = Date.now()
): BandRowSegment[][] {
  if (state.bandMode === 'off') return [];
  const nowSec = Math.floor(nowMs / 1000);
  const cols = bodyColumns > 0 ? bodyColumns : 80;

  const fmtWin = (label: string, w: RateLimitWindow | undefined): BandRowSegment => {
    const eff = effectiveWindow(w, nowSec);
    if (!eff) return { text: `${label} --`, color: 'gray' };
    if (eff.expired) return { text: `${label} ${renderBar(0)} 0% ↺ reset`, color: 'green' };
    return {
      text: `${label} ${renderBar(eff.usedPercentage)} ${Math.floor(eff.usedPercentage)}% ↺ ${formatCountdown(eff.resetsAt, nowSec)}`,
      color: levelColor(eff.usedPercentage),
    };
  };

  const limits = state.live?.rate_limits;
  const row1Raw: BandRowSegment[] =
    !limits?.five_hour && !limits?.seven_day
      ? [{ text: '5h --  wk --', color: 'gray' }]
      : [fmtWin('5h', limits.five_hour), fmtWin('wk', limits.seven_day)];

  const inTok = state.main.input + state.subagent.input;
  const outTok = state.main.output + state.subagent.output;
  row1Raw.push({ text: `↑${formatTokensCompact(inTok)} ↓${formatTokensCompact(outTok)}` });

  const isGw = state.lastGateway || Boolean(state.live?.gateway);
  const liveCost = state.live?.cost?.total_cost_usd;
  const costVal = liveCost !== undefined && liveCost > 0 ? liveCost : state.sessionCostUsd;
  row1Raw.push({ text: isGw ? 'gateway' : formatUsd(costVal), color: isGw ? 'gray' : undefined });
  row1Raw.push({ text: `agent ${formatDurationShort(state.agentDurationMs)}` });

  const fittedRow1Text = fitSegments(
    row1Raw.map((s) => s.text),
    cols
  );
  const row1Count = fittedRow1Text.split(' │ ').length;
  const rows: BandRowSegment[][] = [row1Raw.slice(0, row1Count)];

  if (state.bandMode === 'detail') {
    const cacheCreate = state.main.cacheCreate + state.subagent.cacheCreate;
    const cacheRead = state.main.cacheRead + state.subagent.cacheRead;
    const subTotal = totalTokens(state.subagent);
    const row2Raw: BandRowSegment[] = [
      {
        text: `cache+ ${formatTokensCompact(cacheCreate)} cache↻ ${formatTokensCompact(cacheRead)}`,
        color: 'gray',
      },
      { text: `turns ${state.turns}`, color: 'gray' },
      {
        text: `last ${state.lastTurnCostUsd !== null ? formatUsd(state.lastTurnCostUsd) : isGw ? 'gateway' : '--'}`,
        color: 'gray',
      },
    ];
    if (subTotal > 0) {
      row2Raw.push({ text: `sub ${formatTokensCompact(subTotal)}`, color: 'gray' });
    }
    if (state.live?.updatedAt) {
      const ageMs = nowMs - new Date(state.live.updatedAt).getTime();
      if (Number.isFinite(ageMs) && ageMs >= 5 * 60_000) {
        row2Raw.push({ text: `as of ${formatAge(state.live.updatedAt, nowMs)}`, color: 'yellow' });
      }
    }
    const fittedRow2Text = fitSegments(
      row2Raw.map((s) => s.text),
      cols
    );
    const row2Count = fittedRow2Text.split(' │ ').length;
    rows.push(row2Raw.slice(0, row2Count));
  }

  return rows;
}

export function bandFingerprint(
  state: SessionTrackerState,
  bodyColumns: number,
  nowMs = Date.now()
): string {
  return JSON.stringify(formatBandRows(state, bodyColumns, nowMs));
}

export function parseBandModeArg(
  rawArgs: string
): { kind: 'report' } | { kind: 'band'; mode: BandMode } | { kind: 'error'; message: string } {
  const tokens = rawArgs.trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return { kind: 'report' };
  if (tokens[0] === 'band' && tokens.length === 2) {
    const mode = tokens[1];
    if (mode === 'compact' || mode === 'detail' || mode === 'off') {
      return { kind: 'band', mode };
    }
  }
  return { kind: 'error', message: 'Usage: /tally  |  /tally band compact|detail|off' };
}

export function formatSlashReport(state: SessionTrackerState, nowMs = Date.now()): string {
  const nowSec = Math.floor(nowMs / 1000);
  const fh = effectiveWindow(state.live?.rate_limits?.five_hour, nowSec);
  const wk = effectiveWindow(state.live?.rate_limits?.seven_day, nowSec);
  const fmtLimit = (label: string, w: ReturnType<typeof effectiveWindow>) => {
    if (!w) return `${label}: --`;
    if (w.expired) return `${label}: 0% (reset)`;
    return `${label}: ${Math.floor(w.usedPercentage)}% (resets in ${formatCountdown(w.resetsAt, nowSec)})`;
  };
  const age = state.live?.updatedAt ? ` (as of ${formatAge(state.live.updatedAt, nowMs)})` : '';
  const mainTotal = totalTokens(state.main);
  const subTotal = totalTokens(state.subagent);
  const isGw = state.lastGateway || Boolean(state.live?.gateway);
  const costVal =
    state.live?.cost?.total_cost_usd && state.live.cost.total_cost_usd > 0
      ? state.live.cost.total_cost_usd
      : state.sessionCostUsd;

  return [
    `TokenTally Session Summary (band: ${state.bandMode})`,
    `Limits${age}: ${fmtLimit('5h', fh)} | ${fmtLimit('wk', wk)}`,
    `Main tokens: ${formatTokensCompact(mainTotal)} (in ${formatTokensCompact(state.main.input)} / out ${formatTokensCompact(state.main.output)} / cache+ ${formatTokensCompact(state.main.cacheCreate)} / cache↻ ${formatTokensCompact(state.main.cacheRead)})`,
    `Subagent tokens: ${formatTokensCompact(subTotal)}`,
    `Turns: ${state.turns} | Agent time: ${formatDurationShort(state.agentDurationMs)}`,
    `API-equivalent value: ${isGw ? 'gateway (excluded)' : formatUsd(costVal)}`,
    `Last turn: ${state.lastTurnCostUsd !== null ? formatUsd(state.lastTurnCostUsd) : isGw ? 'gateway' : '--'}`,
    'Tip: run `tally today` or `tally week` for full local transcript history.',
  ].join('\n');
}
