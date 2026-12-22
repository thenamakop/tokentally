import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { makeDedupedKey, readJsonl, readJsonlFromOffset, walkTranscripts } from './reader.js';
import type { TranscriptEntry } from './types.js';

describe('reader', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tt-reader-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  describe('readJsonlFromOffset', () => {
    it('filters to usage-bearing entries by default and skips blank/malformed lines', async () => {
      const file = path.join(tmpDir, 'session.jsonl');
      await fs.writeFile(
        file,
        `${[
          '{"uuid":"u1","type":"user","message":{"content":"hi"}}',
          '',
          'not-json',
          '[]',
          '{"uuid":"a1","type":"assistant","requestId":"r1","message":{"id":"m1","model":"claude-sonnet-5-5","usage":{"input_tokens":100,"output_tokens":50}}}',
          '{"type":"assistant","message":{"usage":{"input_tokens":10}}}',
        ].join('\n')}\n`
      );
      const res = await readJsonlFromOffset(file);
      expect(res.entries).toHaveLength(1);
      expect(res.entries[0].sourcePath).toBe(file);
      expect(res.skippedMalformed).toBe(3);
      expect(res.skippedDuplicates).toBe(0);
    });

    it('dedupes by message.id + top-level requestId even across differing uuids', async () => {
      const file = path.join(tmpDir, 'dupes.jsonl');
      await fs.writeFile(
        file,
        `${[
          '{"uuid":"u1","type":"assistant","requestId":"req-1","message":{"id":"msg-1","model":"claude-opus-5-5","usage":{"input_tokens":100,"output_tokens":10}}}',
          '{"uuid":"u2","type":"assistant","requestId":"req-1","message":{"id":"msg-1","model":"claude-opus-5-5","usage":{"input_tokens":100,"output_tokens":10}}}',
          '{"uuid":"u3","type":"assistant","requestId":"req-2","message":{"id":"msg-1","model":"claude-opus-5-5","usage":{"input_tokens":200,"output_tokens":20}}}',
        ].join('\n')}\n`
      );
      const res = await readJsonl(file);
      expect(res.entries).toHaveLength(2);
      expect(res.skippedDuplicates).toBe(1);
      expect(res.skippedMalformed).toBe(0);
      expect(res.skipped).toBe(1);
    });

    it('holds back incomplete trailing line and resumes cleanly by UTF-8 byte offset', async () => {
      const file = path.join(tmpDir, 'inc.jsonl');
      const line1 =
        '{"uuid":"u1","type":"assistant","requestId":"r1","message":{"id":"m1","model":"claude-haiku-5-5","usage":{"input_tokens":50,"output_tokens":5}},"cwd":"C:/proj/café"}\n';
      const partial =
        '{"uuid":"u2","type":"assistant","requestId":"r2","message":{"id":"m2","model":"claude-haiku-5-5","usage":{"input_tokens":80,"output_tokens":8}}';
      await fs.writeFile(file, line1 + partial, 'utf8');

      const first = await readJsonlFromOffset(file);
      expect(first.entries).toHaveLength(1);
      expect(first.skippedMalformed).toBe(0);
      expect(first.endOffset).toBe(Buffer.byteLength(line1, 'utf8'));

      // Complete trailing line and append duplicate of m1
      const dupLine =
        '{"uuid":"u3","type":"assistant","requestId":"r1","message":{"id":"m1","model":"claude-haiku-5-5","usage":{"input_tokens":50,"output_tokens":5}}}\n';
      await fs.appendFile(file, `}\n${dupLine}`, 'utf8');

      const second = await readJsonlFromOffset(file, {
        startOffset: first.endOffset,
        seenKeys: first.seenKeys,
      });
      expect(second.entries).toHaveLength(1);
      expect(second.entries[0].message?.id).toBe('m2');
      expect(second.skippedDuplicates).toBe(1);

      const third = await readJsonlFromOffset(file, {
        startOffset: second.endOffset,
        seenKeys: second.seenKeys,
      });
      expect(third.entries).toHaveLength(0);
      expect(third.endOffset).toBe(second.endOffset);
    });

    it('supports includeAllTypes and dedupe disabled and flushFinalLine', async () => {
      const file = path.join(tmpDir, 'all.jsonl');
      await fs.writeFile(file, '{"id":"1","type":"user"}\r\n{"id":"1","type":"user"}', 'utf8');
      const res = await readJsonl(file, { includeAllTypes: true, dedupe: false });
      expect(res.entries).toHaveLength(2);
      expect(res.skippedDuplicates).toBe(0);
    });
  });

  describe('walkTranscripts', () => {
    it('finds .jsonl files sorted recursively', async () => {
      await fs.mkdir(path.join(tmpDir, 'proj-b'), { recursive: true });
      await fs.mkdir(path.join(tmpDir, 'proj-a'), { recursive: true });
      await fs.writeFile(path.join(tmpDir, 'proj-b', 'b.jsonl'), '');
      await fs.writeFile(path.join(tmpDir, 'proj-a', 'a.jsonl'), '');
      await fs.writeFile(path.join(tmpDir, 'ignore.txt'), 'x');

      const res = await walkTranscripts(tmpDir);
      expect(res.errors).toEqual([]);
      expect(res.files).toEqual([
        path.join(tmpDir, 'proj-a', 'a.jsonl'),
        path.join(tmpDir, 'proj-b', 'b.jsonl'),
      ]);
    });

    it('reports unreadable or missing root errors instead of swallowing them', async () => {
      const missing = path.join(tmpDir, 'does-not-exist');
      const res = await walkTranscripts(missing);
      expect(res.files).toEqual([]);
      expect(res.errors).toHaveLength(1);
      expect(res.errors[0].path).toBe(missing);
      expect(res.errors[0].code).toBe('ENOENT');
    });
  });

  describe('makeDedupedKey', () => {
    it('prefers message.id over top-level id/uuid', () => {
      const e1: TranscriptEntry = {
        id: 'line-1',
        requestId: 'r1',
        message: { id: 'msg-1' },
      };
      const e2: TranscriptEntry = { uuid: 'u1', requestId: 'r2' };
      const e3: TranscriptEntry = {};
      expect(makeDedupedKey(e1)).toBe('msg-1\u0000r1');
      expect(makeDedupedKey(e2)).toBe('u1\u0000r2');
      expect(makeDedupedKey(e3)).toBe('\u0000');
    });
  });
});
