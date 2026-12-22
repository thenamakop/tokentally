import { readFile } from 'node:fs/promises';
import {
  type StatusLinePayload,
  Store,
  buildLiveSnapshot,
  formatStatusLine,
} from 'tokentally-core/node';

export interface StatuslineCommandOptions {
  readonly fixturePath?: string;
  readonly nowSec?: number;
  readonly columns?: number;
  readonly noWrite?: boolean;
  readonly useColor: boolean;
  readonly json: boolean;
  readonly dataDir: string;
  readonly timeZone: string;
  readonly includeGateway: boolean;
}

export function parseNowSec(raw: string): number {
  if (/^\d+(\.\d+)?$/.test(raw)) {
    const n = Number(raw);
    return n > 1e12 ? Math.floor(n / 1000) : Math.floor(n);
  }
  const ms = Date.parse(raw);
  if (!Number.isFinite(ms)) {
    throw new Error(`Invalid --now value: ${raw}`);
  }
  return Math.floor(ms / 1000);
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * Fast, transcript-free status line renderer and rate-limits sensor.
 */
export async function runStatusline(opts: StatuslineCommandOptions): Promise<void> {
  const nowSec = opts.nowSec ?? Math.floor(Date.now() / 1000);
  const nowMs = nowSec * 1000;

  let raw = '';
  try {
    raw = opts.fixturePath ? await readFile(opts.fixturePath, 'utf8') : await readStdin();
  } catch {
    raw = '';
  }

  let payload: StatusLinePayload | null = null;
  if (raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        payload = parsed as StatusLinePayload;
      }
    } catch {
      payload = null;
    }
  }

  const store = new Store({ dataDir: opts.dataDir });
  const prev = await store.readLive();
  const nextSnapshot = payload ? buildLiveSnapshot(payload, prev, nowMs) : prev;

  if (payload && nextSnapshot && !opts.noWrite) {
    await store.writeLive(nextSnapshot);
  }

  const { line } = formatStatusLine(payload, prev?.rate_limits, {
    nowSec,
    useColor: opts.useColor && !opts.json,
    columns: opts.columns,
    timeZone: opts.timeZone,
    includeGatewayCost: opts.includeGateway,
  });

  const rateLimitsSource =
    payload?.rate_limits?.five_hour || payload?.rate_limits?.seven_day
      ? 'live'
      : prev?.rate_limits?.five_hour || prev?.rate_limits?.seven_day
        ? 'cached'
        : 'none';

  if (opts.json) {
    console.log(JSON.stringify({ line, snapshot: nextSnapshot, rateLimitsSource }, null, 2));
  } else {
    console.log(line);
  }
}
