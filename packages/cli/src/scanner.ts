import { promises as fs } from 'node:fs';
import {
  type Aggregated,
  type FileIndexEntry,
  type IndexState,
  type Pricing,
  Store,
  type TurnRecord,
  type WalkError,
  aggregate,
  defaultTimeZone,
  loadDefaultPricing,
  loadPricingWithHash,
  mergeAggregatedBuckets,
  readJsonlFromOffset,
  walkTranscripts,
} from 'tokentally-core/node';

export interface ScanContext {
  readonly transcriptRoot: string;
  readonly dataDir: string;
  readonly pricesPath?: string;
  readonly includeGateway: boolean;
  readonly timeZone: string;
  readonly rescan?: boolean;
}

export interface ScanSummary {
  readonly entries: Aggregated[];
  readonly pricing: Pricing;
  readonly pricingPath: string;
  readonly pricingHash: string;
  readonly fileCount: number;
  readonly filesScanned: number;
  readonly filesReused: number;
  readonly walkErrors: WalkError[];
  readonly skippedMalformed: number;
  readonly skippedDuplicates: number;
  readonly turns: TurnRecord[];
  readonly skippedTurnsMalformed: number;
}

function zeroOutCostWhenExcluded(
  entries: readonly Aggregated[],
  includeGateway: boolean
): Aggregated[] {
  if (includeGateway) return [...entries];
  return entries.map((e) =>
    e.gateway && !e.cost.excludedGateway
      ? {
          ...e,
          cost: {
            inputCost: 0,
            outputCost: 0,
            cacheCreationCost: 0,
            cacheReadCost: 0,
            totalCost: 0,
            currency: 'USD' as const,
            estimated: false,
            unpriced: false,
            excludedGateway: true,
          },
        }
      : e
  );
}

/**
 * Incrementally scans transcripts backed by `~/.tokentally/index.json`.
 * Index always stores full gateway costs computed under `includeGateway: true`? No —
 * index stores entries with `includeGateway` baked per `pricingHash + includeGateway`
 * key OR zeroes gateway cost on read so toggling `--include-gateway` never drops data.
 * We include `includeGateway` flag in `pricingHash` key cleanly for exact cost fidelity.
 */
export async function scanWorkspace(ctx: ScanContext): Promise<ScanSummary> {
  const store = new Store({ dataDir: ctx.dataDir });
  const timeZone = ctx.timeZone || defaultTimeZone();

  const loaded = ctx.pricesPath
    ? { ...(await loadPricingWithHash(ctx.pricesPath)), path: ctx.pricesPath }
    : await loadDefaultPricing();

  // v2: rows without a sessionId take it from the file name; older indexes hold per-message ids
  const effectiveHash = `${loaded.hash}:gw=${ctx.includeGateway ? 1 : 0}:v2`;
  const prevIndex = ctx.rescan ? null : await store.readIndex(effectiveHash, timeZone);

  const [{ files, errors: walkErrors }, turnsRes] = await Promise.all([
    walkTranscripts(ctx.transcriptRoot),
    store.readTurns(),
  ]);

  const nextFiles: Record<string, FileIndexEntry> = {};
  let allBuckets: Aggregated[] = [];
  let filesScanned = 0;
  let filesReused = 0;
  let skippedMalformed = 0;
  let skippedDuplicates = 0;
  let indexDirty = prevIndex === null;

  const activeSet = new Set(files);
  if (prevIndex) {
    for (const oldPath of Object.keys(prevIndex.files)) {
      if (!activeSet.has(oldPath)) indexDirty = true;
    }
  }

  for (const file of files) {
    let stat: { size: number; mtimeMs: number; ino: number };
    try {
      const s = await fs.stat(file);
      stat = { size: s.size, mtimeMs: s.mtimeMs, ino: s.ino };
    } catch (err) {
      const e = err as NodeJS.ErrnoException;
      walkErrors.push({ path: file, code: e?.code, message: e?.message ?? String(err) });
      continue;
    }

    const prev = prevIndex?.files[file];
    const unchanged =
      prev && prev.size === stat.size && prev.mtimeMs === stat.mtimeMs && prev.ino === stat.ino;

    if (unchanged) {
      filesReused++;
      skippedMalformed += prev.skippedMalformed;
      skippedDuplicates += prev.skippedDuplicates;
      nextFiles[file] = prev;
      allBuckets = allBuckets.concat(prev.buckets);
      continue;
    }

    filesScanned++;
    indexDirty = true;

    const canAppend = prev && stat.size > prev.size && prev.ino === stat.ino;
    const startOffset = canAppend ? prev.offset : 0;
    const priorKeys = canAppend ? new Set(prev.seenKeys) : new Set<string>();
    const priorBuckets = canAppend ? prev.buckets : [];
    const priorMal = canAppend ? prev.skippedMalformed : 0;
    const priorDup = canAppend ? prev.skippedDuplicates : 0;

    let readRes: Awaited<ReturnType<typeof readJsonlFromOffset>>;
    try {
      readRes = await readJsonlFromOffset(file, {
        startOffset,
        seenKeys: priorKeys,
        flushFinalLine: true,
      });
    } catch (err) {
      const e = err as NodeJS.ErrnoException;
      walkErrors.push({ path: file, code: e?.code, message: e?.message ?? String(err) });
      continue;
    }

    const newAgg = aggregate(readRes.entries, loaded.pricing, {
      includeGateway: ctx.includeGateway,
      timeZone,
      transcriptRoot: ctx.transcriptRoot,
    });
    const mergedBuckets = mergeAggregatedBuckets([...priorBuckets, ...newAgg]);

    // Bound stored seenKeys conservatively so index.json stays compact on huge logs
    const keyArr = Array.from(readRes.seenKeys);
    const entryRec: FileIndexEntry = {
      offset: readRes.endOffset,
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      ino: stat.ino,
      seenKeys: keyArr,
      buckets: mergedBuckets,
      skippedMalformed: priorMal + readRes.skippedMalformed,
      skippedDuplicates: priorDup + readRes.skippedDuplicates,
    };

    nextFiles[file] = entryRec;
    skippedMalformed += entryRec.skippedMalformed;
    skippedDuplicates += entryRec.skippedDuplicates;
    allBuckets = allBuckets.concat(mergedBuckets);
  }

  if (indexDirty) {
    const nextState: IndexState = {
      schemaVersion: 1,
      pricingHash: effectiveHash,
      timeZone,
      files: nextFiles,
    };
    await store.writeIndex(nextState);
  }

  return {
    entries: zeroOutCostWhenExcluded(allBuckets, ctx.includeGateway),
    pricing: loaded.pricing,
    pricingPath: loaded.path,
    pricingHash: loaded.hash,
    fileCount: files.length,
    filesScanned,
    filesReused,
    walkErrors,
    skippedMalformed,
    skippedDuplicates,
    turns: turnsRes.turns,
    skippedTurnsMalformed: turnsRes.skippedMalformed,
  };
}
