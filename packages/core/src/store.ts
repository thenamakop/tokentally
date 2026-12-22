import crypto from 'node:crypto';
import { promises as fs, createReadStream } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { buildLiveSnapshot } from './statusline.js';
import type { IndexState, LiveSnapshot, Pricing, StatusLinePayload, TurnRecord } from './types.js';

export function defaultDataDir(): string {
  return process.env.TOKENTALLY_DATA_DIR || path.join(os.homedir(), '.tokentally');
}

export function defaultTranscriptRoot(): string {
  return process.env.CLAUDE_PROJECTS_DIR || path.join(os.homedir(), '.claude', 'projects');
}

export async function loadPricing(pricesPath: string): Promise<Pricing> {
  const text = await fs.readFile(pricesPath, 'utf8');
  return JSON.parse(text) as Pricing;
}

export async function loadPricingWithHash(
  pricesPath: string
): Promise<{ pricing: Pricing; hash: string }> {
  const text = await fs.readFile(pricesPath, 'utf8');
  const hash = crypto.createHash('sha256').update(text).digest('hex');
  return { pricing: JSON.parse(text) as Pricing, hash };
}

/**
 * Resolves the bundled `prices.json` both when running from `packages/core/dist`
 * and when esbuild-bundled into `packages/cli/dist/index.js`.
 */
export async function resolveDefaultPricesPath(): Promise<string> {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.join(here, 'prices.json'),
    path.join(here, '..', 'prices.json'),
    path.join(here, '..', '..', 'core', 'prices.json'),
  ];
  for (const c of candidates) {
    try {
      await fs.access(c);
      return c;
    } catch {
      // try next candidate
    }
  }
  return candidates[0];
}

export async function loadDefaultPricing(): Promise<{
  pricing: Pricing;
  hash: string;
  path: string;
}> {
  const p = await resolveDefaultPricesPath();
  const { pricing, hash } = await loadPricingWithHash(p);
  return { pricing, hash, path: p };
}

function isRetryableFsError(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException)?.code;
  return code === 'EPERM' || code === 'EBUSY' || code === 'EACCES';
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function writeAtomic(filePath: string, content: string): Promise<void> {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });
  const tmp = `${filePath}.${process.pid}.${crypto.randomUUID()}.tmp`;
  await fs.writeFile(tmp, content, 'utf8');

  let lastErr: unknown;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      await fs.rename(tmp, filePath);
      return;
    } catch (err) {
      lastErr = err;
      if (!isRetryableFsError(err)) break;
      await sleep(15 * (attempt + 1));
    }
  }

  try {
    await fs.unlink(tmp);
  } catch {
    // ignore cleanup failure
  }
  throw lastErr;
}

export interface StoreOptions {
  readonly dataDir?: string;
}

export class Store {
  readonly dataDir: string;
  readonly livePath: string;
  readonly turnsPath: string;
  readonly indexPath: string;

  constructor(opts: StoreOptions = {}) {
    this.dataDir = opts.dataDir ?? defaultDataDir();
    this.livePath = path.join(this.dataDir, 'live.json');
    this.turnsPath = path.join(this.dataDir, 'turns.jsonl');
    this.indexPath = path.join(this.dataDir, 'index.json');
  }

  async ensureDir(): Promise<void> {
    await fs.mkdir(this.dataDir, { recursive: true });
  }

  async readLive(): Promise<LiveSnapshot | null> {
    try {
      const text = await fs.readFile(this.livePath, 'utf8');
      const parsed = JSON.parse(text) as LiveSnapshot;
      if (!parsed || typeof parsed !== 'object') return null;
      return parsed;
    } catch {
      return null;
    }
  }

  async writeLive(snapshot: LiveSnapshot): Promise<void> {
    await this.ensureDir();
    await writeAtomic(this.livePath, `${JSON.stringify(snapshot, null, 2)}\n`);
  }

  async mergeAndWriteLive(payload: StatusLinePayload, nowMs = Date.now()): Promise<LiveSnapshot> {
    const prev = await this.readLive();
    const next = buildLiveSnapshot(payload, prev, nowMs);
    await this.writeLive(next);
    return next;
  }

  async appendTurn(record: TurnRecord): Promise<void> {
    if (!record.session_id || !record.timestamp || !record.usage) {
      throw new Error('Invalid turn record: missing required fields');
    }
    await this.ensureDir();
    const line = Buffer.from(`${JSON.stringify(record)}\n`, 'utf8');
    let lastErr: unknown;
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        await fs.appendFile(this.turnsPath, line);
        return;
      } catch (err) {
        lastErr = err;
        if (!isRetryableFsError(err)) break;
        await sleep(15 * (attempt + 1));
      }
    }
    throw lastErr;
  }

  async readTurns(): Promise<{ turns: TurnRecord[]; skippedMalformed: number }> {
    const turns: TurnRecord[] = [];
    let skippedMalformed = 0;
    try {
      await fs.access(this.turnsPath);
    } catch {
      return { turns, skippedMalformed };
    }

    const stream = createReadStream(this.turnsPath, { encoding: 'utf8' });
    const rl = readline.createInterface({ input: stream, crlfDelay: Number.POSITIVE_INFINITY });
    for await (const line of rl) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const parsed = JSON.parse(trimmed) as TurnRecord;
        if (parsed && typeof parsed === 'object' && parsed.session_id && parsed.usage) {
          turns.push(parsed);
        } else {
          skippedMalformed++;
        }
      } catch {
        skippedMalformed++;
      }
    }
    return { turns, skippedMalformed };
  }

  async readIndex(
    expectedPricingHash?: string,
    expectedTimeZone?: string
  ): Promise<IndexState | null> {
    try {
      const text = await fs.readFile(this.indexPath, 'utf8');
      const parsed = JSON.parse(text) as IndexState;
      if (
        !parsed ||
        parsed.schemaVersion !== 1 ||
        !parsed.files ||
        typeof parsed.files !== 'object'
      ) {
        return null;
      }
      if (expectedPricingHash && parsed.pricingHash !== expectedPricingHash) return null;
      if (expectedTimeZone && parsed.timeZone !== expectedTimeZone) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  async writeIndex(index: IndexState): Promise<void> {
    await this.ensureDir();
    await writeAtomic(this.indexPath, JSON.stringify(index));
  }
}
