import { promises as fs, createReadStream } from 'node:fs';
import path from 'node:path';
import type { ReadResult, TranscriptEntry, WalkError, WalkResult } from './types.js';

export interface ReadOptions {
  readonly startOffset?: number;
  readonly dedupe?: boolean;
  readonly seenKeys?: Set<string>;
  readonly includeAllTypes?: boolean;
  readonly flushFinalLine?: boolean;
}

const DEDUPE_KEY_SEP = '\u0000';

/**
 * Deduplicates streaming/repeated assistant usage rows by `message.id` + top-level `requestId`.
 * Falls back to entry `id`/`uuid` only when `message.id` is absent.
 */
export function makeDedupedKey(entry: TranscriptEntry): string {
  const primaryId = entry.message?.id ?? entry.id ?? entry.uuid ?? '';
  return `${primaryId}${DEDUPE_KEY_SEP}${entry.requestId ?? ''}`;
}

function hasUsage(entry: TranscriptEntry): boolean {
  return Boolean(entry.message?.usage && typeof entry.message.usage === 'object');
}

/**
 * Byte-offset streaming JSONL reader.
 * Never loads the full file into memory, never advances `endOffset` past an incomplete
 * trailing line (unless `flushFinalLine: true`), and skips non-usage lines by default.
 */
export async function readJsonlFromOffset(
  filePath: string,
  options: ReadOptions = {}
): Promise<ReadResult> {
  const startOffset = options.startOffset ?? 0;
  const dedupe = options.dedupe !== false;
  const includeAllTypes = options.includeAllTypes ?? false;
  const flushFinalLine = options.flushFinalLine ?? false;
  const seenKeys = options.seenKeys ? new Set(options.seenKeys) : new Set<string>();
  const entries: TranscriptEntry[] = [];
  let skippedMalformed = 0;
  let skippedDuplicates = 0;
  let offset = startOffset;

  let leftover = Buffer.alloc(0);

  const processLine = (lineBuf: Buffer) => {
    const lineStr = lineBuf.toString('utf8').replace(/\r$/, '');
    const trimmed = lineStr.trim();
    if (!trimmed) return;

    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      skippedMalformed++;
      return;
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      skippedMalformed++;
      return;
    }

    const raw = parsed as TranscriptEntry;
    if (!includeAllTypes && !hasUsage(raw)) {
      return;
    }

    const entryId = raw.id ?? raw.uuid;
    const entry: TranscriptEntry = {
      ...raw,
      id: entryId ?? raw.message?.id,
      sourcePath: filePath,
    };

    if (!entry.id && !entry.message?.id) {
      skippedMalformed++;
      return;
    }

    if (dedupe) {
      const key = makeDedupedKey(entry);
      if (key !== DEDUPE_KEY_SEP) {
        if (seenKeys.has(key)) {
          skippedDuplicates++;
          return;
        }
        seenKeys.add(key);
      }
    }

    entries.push(entry);
  };

  const stat = await fs.stat(filePath);
  if (startOffset >= stat.size) {
    return { entries, endOffset: stat.size, skippedMalformed, skippedDuplicates, seenKeys };
  }

  const stream = createReadStream(filePath, { start: startOffset });

  for await (const chunk of stream) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    const combined = leftover.length > 0 ? Buffer.concat([leftover, buf]) : buf;
    let lineStart = 0;

    for (;;) {
      const nlIdx = combined.indexOf(0x0a, lineStart);
      if (nlIdx === -1) break;
      const lineBuf = combined.subarray(lineStart, nlIdx);
      processLine(lineBuf);
      offset += nlIdx - lineStart + 1;
      lineStart = nlIdx + 1;
    }

    leftover = combined.subarray(lineStart);
  }

  if (flushFinalLine && leftover.length > 0) {
    processLine(leftover);
    offset += leftover.length;
  }

  return { entries, endOffset: offset, skippedMalformed, skippedDuplicates, seenKeys };
}

export async function readJsonl(
  filePath: string,
  options: Omit<ReadOptions, 'startOffset' | 'flushFinalLine'> = {}
): Promise<{
  entries: TranscriptEntry[];
  skipped: number;
  skippedMalformed: number;
  skippedDuplicates: number;
  endOffset: number;
}> {
  const result = await readJsonlFromOffset(filePath, {
    ...options,
    startOffset: 0,
    flushFinalLine: true,
  });
  return {
    entries: result.entries,
    skipped: result.skippedMalformed + result.skippedDuplicates,
    skippedMalformed: result.skippedMalformed,
    skippedDuplicates: result.skippedDuplicates,
    endOffset: result.endOffset,
  };
}

export async function walkTranscripts(root: string): Promise<WalkResult> {
  const files: string[] = [];
  const errors: WalkError[] = [];

  async function walk(dir: string) {
    let entries: { isDirectory(): boolean; isFile(): boolean; name: string }[];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch (err) {
      const e = err as NodeJS.ErrnoException;
      errors.push({
        path: dir,
        code: e?.code,
        message: e?.message ?? String(err),
      });
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
        files.push(full);
      }
    }
  }

  await walk(root);
  files.sort();
  return { files, errors };
}
