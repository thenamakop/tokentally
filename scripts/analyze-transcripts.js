#!/usr/bin/env node
/**
 * Read-only transcript scanner for TokenTally.
 * Prints only keys, counts, byte sizes, model ids and timestamps.
 */

import { createReadStream, readdirSync, statSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import readline from 'node:readline';

const ROOT =
  process.argv[2] || process.env.CLAUDE_PROJECTS_DIR || join(os.homedir(), '.claude', 'projects');

function walkJsonl(dir, out = [], errors = []) {
  try {
    const entries = readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walkJsonl(full, out, errors);
      } else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
        out.push(full);
      }
    }
  } catch (err) {
    errors.push({ dir, code: err?.code ?? 'ERR' });
  }
  return { files: out.sort(), errors };
}

function classifyModel(modelId) {
  if (modelId === '<synthetic>') return 'synthetic';
  if (modelId.startsWith('claude-')) return 'anthropic';
  return 'gateway';
}

async function analyze() {
  const { files, errors } = walkJsonl(ROOT);
  let totalSizeBytes = 0;

  const messageTypes = new Set();
  const usageFields = new Set();
  const cacheCreationFields = new Set();
  const anthropicModels = new Set();
  const syntheticModels = new Set();
  const gatewayModels = new Set();

  const seenTopReq = new Map();
  const seenMsgReq = new Set();

  let dupTopCount = 0;
  let dupTopIdentical = 0;
  let dupTopDiffering = 0;
  let dupMsgReqCount = 0;
  let malformedCount = 0;
  let totalLines = 0;
  let assistantWithUsage = 0;
  let minTs = null;
  let maxTs = null;
  let readErrors = 0;

  for (const file of files) {
    try {
      const stats = statSync(file);
      totalSizeBytes += stats.size;

      const stream = createReadStream(file);
      const rl = readline.createInterface({ input: stream, crlfDelay: Number.POSITIVE_INFINITY });

      for await (const line of rl) {
        if (!line.trim()) continue;
        totalLines++;

        let obj;
        try {
          obj = JSON.parse(line);
        } catch {
          malformedCount++;
          continue;
        }

        if (obj?.type) messageTypes.add(obj.type);
        if (typeof obj?.timestamp === 'string') {
          if (minTs === null || obj.timestamp < minTs) minTs = obj.timestamp;
          if (maxTs === null || obj.timestamp > maxTs) maxTs = obj.timestamp;
        }

        const msg = obj?.message;
        if (!msg) continue;

        if (typeof msg.model === 'string') {
          const kind = classifyModel(msg.model);
          if (kind === 'anthropic') anthropicModels.add(msg.model);
          else if (kind === 'synthetic') syntheticModels.add(msg.model);
          else gatewayModels.add(msg.model);
        }

        if (msg.usage && typeof msg.usage === 'object') {
          if (obj.type === 'assistant') assistantWithUsage++;
          for (const key of Object.keys(msg.usage)) {
            usageFields.add(key);
          }
          if (msg.usage.cache_creation && typeof msg.usage.cache_creation === 'object') {
            for (const key of Object.keys(msg.usage.cache_creation)) {
              cacheCreationFields.add(key);
            }
          }
        }

        const msgId = msg.id;
        if (msgId && obj.requestId) {
          const key = `${msgId}|${obj.requestId}`;
          const sig = msg.usage
            ? [
                msg.usage.input_tokens ?? 0,
                msg.usage.output_tokens ?? 0,
                msg.usage.cache_creation_input_tokens ?? 0,
                msg.usage.cache_read_input_tokens ?? 0,
              ].join(',')
            : 'none';
          if (seenTopReq.has(key)) {
            dupTopCount++;
            if (seenTopReq.get(key) === sig) dupTopIdentical++;
            else dupTopDiffering++;
          } else {
            seenTopReq.set(key, sig);
          }
        }

        if (msgId && msg.requestId) {
          const key = `${msgId}|${msg.requestId}`;
          if (seenMsgReq.has(key)) dupMsgReqCount++;
          else seenMsgReq.add(key);
        }
      }
    } catch {
      readErrors++;
    }
  }

  console.log('Files:', files.length);
  console.log('Directory walk errors:', errors.length);
  console.log('File read errors:', readErrors);
  console.log('Total size (bytes):', totalSizeBytes);
  console.log('Total lines scanned:', totalLines);
  console.log('Assistant entries with usage:', assistantWithUsage);
  console.log('Malformed lines skipped:', malformedCount);
  console.log('Timestamp range:', minTs ?? 'none', 'to', maxTs ?? 'none');
  console.log(`Message types (${messageTypes.size}):`, Array.from(messageTypes).sort().join(', '));
  console.log('Usage fields:', Array.from(usageFields).sort().join(', '));
  console.log('Cache creation sub-fields:', Array.from(cacheCreationFields).sort().join(', '));
  console.log(
    `Anthropic models (${anthropicModels.size}):`,
    Array.from(anthropicModels).sort().join(', ')
  );
  console.log(
    `Synthetic models (${syntheticModels.size}):`,
    Array.from(syntheticModels).sort().join(', ')
  );
  console.log(
    `Gateway models (${gatewayModels.size}):`,
    Array.from(gatewayModels).sort().join(', ')
  );
  console.log(
    'Duplicate (message.id + top-level requestId):',
    dupTopCount,
    `(identical: ${dupTopIdentical}, differing: ${dupTopDiffering})`
  );
  console.log('Duplicate (message.id + message.requestId):', dupMsgReqCount);
}

analyze().catch((err) => {
  console.error('Fatal error during analysis:', err.message);
  process.exit(1);
});
