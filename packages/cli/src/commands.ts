import {
  type Aggregated,
  Store,
  type TurnRecord,
  applyTurnDurations,
  formatAge,
  formatDurationShort,
  formatTokensCompact,
  formatUsd,
  isoWeek,
  loadDefaultPricing,
  loadPricing,
  toLocalDate,
  totalsFor,
} from 'tokentally-core/node';
import { scanWorkspace } from './scanner.js';
import { parseNowSec, runStatusline } from './statusline.js';

export interface CommandContext {
  readonly transcriptRoot: string;
  readonly dataDir: string;
  readonly pricesPath?: string;
  readonly includeGateway: boolean;
  readonly json: boolean;
  readonly useColor: boolean;
  readonly timeZone: string;
  readonly rescan: boolean;
  readonly version: string;
}

export interface CommandResult {
  readonly exitCode: number;
}

function padRight(str: string, width: number): string {
  return str.length >= width ? str : str + ' '.repeat(width - str.length);
}

function padLeft(str: string, width: number): string {
  return str.length >= width ? str : ' '.repeat(width - str.length) + str;
}

function printTotalsTable(
  title: string,
  entries: readonly Aggregated[],
  turns: readonly TurnRecord[],
  skippedLines: number
): void {
  const baseTotals = totalsFor(entries, skippedLines);
  const totals = applyTurnDurations(baseTotals, turns);

  console.log(title);
  console.log(
    `  Requests: ${totals.count} (gateway: ${totals.gatewayCount} across ${totals.gatewaySessions} session(s), synthetic: ${totals.syntheticCount})`
  );
  console.log(
    `  Tokens:   ${totals.usage.totalTokens.toLocaleString()} (in ${formatTokensCompact(totals.usage.inputTokens)} / out ${formatTokensCompact(totals.usage.outputTokens)} / cache+ ${formatTokensCompact(totals.usage.cacheCreationTokens)} / cache↻ ${formatTokensCompact(totals.usage.cacheReadTokens)})`
  );
  const valNote = totals.cost.excludedGateway
    ? ' (gateway excluded; pass --include-gateway to include)'
    : '';
  console.log(`  API-equivalent value: ${formatUsd(totals.cost.totalCost)}${valNote}`);
  console.log(
    `  Agent time: ${formatDurationShort(totals.time.durationMs)} (source: ${totals.time.source})`
  );
  if (totals.estimatedCount > 0) {
    console.log(`  Estimated rows (family fallback): ${totals.estimatedCount}`);
  }
  if (totals.unpricedModels.length > 0) {
    console.log(`  Unpriced models: ${totals.unpricedModels.join(', ')}`);
  }
  if (skippedLines > 0) {
    console.log(`  Skipped malformed lines: ${skippedLines}`);
  }

  const byModel = new Map<string, Aggregated[]>();
  for (const e of entries) {
    const list = byModel.get(e.model);
    if (list) list.push(e);
    else byModel.set(e.model, [e]);
  }
  if (byModel.size > 0) {
    console.log('');
    console.log(
      `  ${padRight('Model', 34)} ${padLeft('Reqs', 5)} ${padLeft('Tokens', 9)} ${padLeft('API-equiv', 10)}  Tag`
    );
    const rows = Array.from(byModel.entries())
      .map(([model, list]) => ({ model, t: totalsFor(list), sample: list[0] }))
      .sort((a, b) => b.t.usage.totalTokens - a.t.usage.totalTokens);
    for (const r of rows) {
      const tag = r.sample.gateway
        ? 'gateway'
        : r.sample.modelKind === 'synthetic'
          ? 'synthetic'
          : r.t.cost.unpriced
            ? 'unpriced'
            : r.t.cost.estimated
              ? 'estimated'
              : 'exact';
      console.log(
        `  ${padRight(r.model.slice(0, 34), 34)} ${padLeft(String(r.t.count), 5)} ${padLeft(formatTokensCompact(r.t.usage.totalTokens), 9)} ${padLeft(r.sample.gateway && r.t.cost.excludedGateway ? '-' : formatUsd(r.t.cost.totalCost), 10)}  ${tag}`
      );
    }
  }
}

export async function runCommand(
  command: string,
  ctx: CommandContext,
  args: readonly string[]
): Promise<number> {
  if (command === 'statusline') {
    let fixturePath: string | undefined;
    let nowSec: number | undefined;
    let columns: number | undefined;
    let noWrite = false;

    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (a === '--fixture' && i + 1 < args.length) {
        fixturePath = args[++i];
      } else if (a === '--now' && i + 1 < args.length) {
        nowSec = parseNowSec(args[++i]);
      } else if (a === '--columns' && i + 1 < args.length) {
        const c = Number(args[++i]);
        if (!Number.isInteger(c) || c <= 0) {
          console.error(`Invalid --columns value: ${args[i]}`);
          return 2;
        }
        columns = c;
      } else if (a === '--no-write') {
        noWrite = true;
      } else if (a.startsWith('-')) {
        console.error(`Unknown flag for statusline: ${a}`);
        return 2;
      } else if (!fixturePath) {
        fixturePath = a;
      } else {
        console.error(`Unexpected argument: ${a}`);
        return 2;
      }
    }

    await runStatusline({
      fixturePath,
      nowSec,
      columns,
      noWrite,
      useColor: ctx.useColor,
      json: ctx.json,
      dataDir: ctx.dataDir,
      timeZone: ctx.timeZone,
      includeGateway: ctx.includeGateway,
    });
    return 0;
  }

  if (command === 'today') {
    if (args.length > 0) {
      console.error(`Unexpected argument for today: ${args[0]}`);
      return 2;
    }
    const scan = await scanWorkspace(ctx);
    const today = toLocalDate(new Date(), ctx.timeZone);
    const filtered = scan.entries.filter((e) => e.day === today);
    const matchingTurns = scan.turns.filter(
      (t) => toLocalDate(t.timestamp, ctx.timeZone) === today
    );
    const totals = applyTurnDurations(totalsFor(filtered, scan.skippedMalformed), matchingTurns);
    if (ctx.json) {
      console.log(
        JSON.stringify(
          {
            day: today,
            timeZone: ctx.timeZone,
            totals,
            count: filtered.length,
            filesScanned: scan.filesScanned,
            filesReused: scan.filesReused,
          },
          null,
          2
        )
      );
    } else {
      printTotalsTable(
        `Today (${today}, ${ctx.timeZone})`,
        filtered,
        matchingTurns,
        scan.skippedMalformed
      );
    }
    return 0;
  }

  if (command === 'week') {
    if (args.length > 0) {
      console.error(`Unexpected argument for week: ${args[0]}`);
      return 2;
    }
    const scan = await scanWorkspace(ctx);
    const today = toLocalDate(new Date(), ctx.timeZone);
    const weekLabel = isoWeek(today);
    const filtered = scan.entries.filter((e) => e.week === weekLabel);
    const matchingTurns = scan.turns.filter(
      (t) => isoWeek(toLocalDate(t.timestamp, ctx.timeZone)) === weekLabel
    );
    const totals = applyTurnDurations(totalsFor(filtered, scan.skippedMalformed), matchingTurns);
    if (ctx.json) {
      console.log(
        JSON.stringify(
          {
            week: weekLabel,
            timeZone: ctx.timeZone,
            totals,
            count: filtered.length,
            filesScanned: scan.filesScanned,
            filesReused: scan.filesReused,
          },
          null,
          2
        )
      );
    } else {
      printTotalsTable(
        `Week (${weekLabel}, ${ctx.timeZone})`,
        filtered,
        matchingTurns,
        scan.skippedMalformed
      );
      const byDay = new Map<string, Aggregated[]>();
      for (const e of filtered) {
        const list = byDay.get(e.day);
        if (list) list.push(e);
        else byDay.set(e.day, [e]);
      }
      if (byDay.size > 0) {
        console.log('');
        console.log(
          `  ${padRight('Day', 12)} ${padLeft('Reqs', 5)} ${padLeft('Tokens', 9)} ${padLeft('API-equiv', 10)}`
        );
        for (const day of Array.from(byDay.keys()).sort()) {
          const dt = totalsFor(byDay.get(day) ?? []);
          console.log(
            `  ${padRight(day, 12)} ${padLeft(String(dt.count), 5)} ${padLeft(formatTokensCompact(dt.usage.totalTokens), 9)} ${padLeft(formatUsd(dt.cost.totalCost), 10)}`
          );
        }
      }
    }
    return 0;
  }

  if (command === 'session') {
    const useLatest = args.includes('--latest');
    const positionals = args.filter((a) => a !== '--latest');
    const unknown = args.find((a) => a.startsWith('-') && a !== '--latest');
    if (unknown) {
      console.error(`Unknown flag for session: ${unknown}`);
      return 2;
    }
    if (!useLatest && positionals.length !== 1) {
      console.error('Usage: tally session --latest | <session-id>');
      return 2;
    }

    const scan = await scanWorkspace(ctx);
    let sessionId = positionals[0];
    if (useLatest) {
      let latestTs = '';
      let latestSession = '';
      for (const e of scan.entries) {
        if (e.timestamp && e.timestamp >= latestTs) {
          latestTs = e.timestamp;
          latestSession = e.sessionId;
        }
      }
      if (!latestSession) {
        console.error('No sessions found.');
        return 1;
      }
      sessionId = latestSession;
    }

    const filtered = scan.entries.filter(
      (e) => e.sessionId === sessionId || e.sessionId.startsWith(sessionId)
    );
    if (filtered.length === 0) {
      console.error(`Session not found: ${sessionId}`);
      return 1;
    }
    const resolvedId = filtered[0].sessionId;
    const exact = scan.entries.filter((e) => e.sessionId === resolvedId);
    const matchingTurns = scan.turns.filter((t) => t.session_id === resolvedId);
    const totals = applyTurnDurations(totalsFor(exact, scan.skippedMalformed), matchingTurns);
    if (ctx.json) {
      console.log(JSON.stringify({ session: resolvedId, totals, count: exact.length }, null, 2));
    } else {
      printTotalsTable(`Session (${resolvedId})`, exact, matchingTurns, scan.skippedMalformed);
    }
    return 0;
  }

  if (command === 'projects') {
    let top = 5;
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (a === '--top') {
        const raw = args[++i];
        if (!raw || !/^\d+$/.test(raw) || Number(raw) <= 0) {
          console.error(`Invalid --top value: ${raw ?? '(missing)'} (expected positive integer)`);
          return 2;
        }
        top = Number(raw);
      } else {
        console.error(`Unknown argument for projects: ${a}`);
        return 2;
      }
    }
    const scan = await scanWorkspace(ctx);
    const byProject = new Map<string, Aggregated[]>();
    for (const e of scan.entries) {
      const list = byProject.get(e.project);
      if (list) list.push(e);
      else byProject.set(e.project, [e]);
    }
    const ranked = Array.from(byProject.entries())
      .map(([project, list]) => {
        const projTurns = scan.turns.filter((t) => t.project === project);
        return { project, totals: applyTurnDurations(totalsFor(list), projTurns) };
      })
      .sort((a, b) => b.totals.usage.totalTokens - a.totals.usage.totalTokens)
      .slice(0, top);

    if (ctx.json) {
      console.log(JSON.stringify(ranked, null, 2));
    } else {
      console.log(`Top ${top} projects by tokens:`);
      console.log(
        `  ${padRight('Project', 30)} ${padLeft('Tokens', 9)} ${padLeft('API-equiv', 10)} ${padLeft('Time', 7)} ${padLeft('GW', 4)}`
      );
      for (const r of ranked) {
        console.log(
          `  ${padRight(r.project.slice(0, 30), 30)} ${padLeft(formatTokensCompact(r.totals.usage.totalTokens), 9)} ${padLeft(formatUsd(r.totals.cost.totalCost), 10)} ${padLeft(formatDurationShort(r.totals.time.durationMs), 7)} ${padLeft(String(r.totals.gatewaySessions), 4)}`
        );
      }
    }
    return 0;
  }

  if (command === 'doctor') {
    const issues: string[] = [];
    const store = new Store({ dataDir: ctx.dataDir });
    const nowMs = Date.now();
    let pricingInfo: { path: string; asOf: string; source: string } | null = null;
    try {
      const loaded = ctx.pricesPath
        ? { pricing: await loadPricing(ctx.pricesPath), path: ctx.pricesPath }
        : await loadDefaultPricing();
      pricingInfo = {
        path: loaded.path,
        asOf: loaded.pricing.asOf,
        source: loaded.pricing.source,
      };
    } catch {
      issues.push(`Pricing file not found or invalid: ${ctx.pricesPath ?? '(bundled)'}`);
    }

    const live = await store.readLive();
    const liveAge = formatAge(live?.updatedAt, nowMs);
    const hasLimits = Boolean(live?.rate_limits?.five_hour || live?.rate_limits?.seven_day);
    let scanInfo: {
      fileCount: number;
      walkErrors: { path: string; code?: string; message: string }[];
      gatewayModels: string[];
      syntheticCount: number;
      estimatedModels: string[];
      unpricedModels: string[];
      fastModels: string[];
      skippedMalformed: number;
      turnsCount: number;
      skippedTurnsMalformed: number;
    } = {
      fileCount: 0,
      walkErrors: [],
      gatewayModels: [],
      syntheticCount: 0,
      estimatedModels: [],
      unpricedModels: [],
      fastModels: [],
      skippedMalformed: 0,
      turnsCount: 0,
      skippedTurnsMalformed: 0,
    };

    if (pricingInfo) {
      const scan = await scanWorkspace(ctx);
      const gwModels = new Set<string>();
      const estModels = new Set<string>();
      const unpModels = new Set<string>();
      const fastModels = new Set<string>();
      let syntheticCount = 0;
      for (const e of scan.entries) {
        if (e.gateway) gwModels.add(e.model);
        if (e.modelKind === 'synthetic') syntheticCount += e.count;
        if (e.cost.estimated) estModels.add(e.model);
        if (e.cost.unpriced) unpModels.add(e.model);
        if (e.cost.fast) fastModels.add(e.model);
      }
      scanInfo = {
        fileCount: scan.fileCount,
        walkErrors: scan.walkErrors,
        gatewayModels: Array.from(gwModels).sort(),
        syntheticCount,
        estimatedModels: Array.from(estModels).sort(),
        unpricedModels: Array.from(unpModels).sort(),
        fastModels: Array.from(fastModels).sort(),
        skippedMalformed: scan.skippedMalformed,
        turnsCount: scan.turns.length,
        skippedTurnsMalformed: scan.skippedTurnsMalformed,
      };
      if (scan.walkErrors.length > 0) {
        issues.push(`${scan.walkErrors.length} unreadable path(s) under ${ctx.transcriptRoot}`);
      } else if (scan.fileCount === 0) {
        issues.push(`No transcript files found under ${ctx.transcriptRoot}`);
      }
      if (unpModels.size > 0) {
        issues.push(`Unpriced model(s): ${Array.from(unpModels).sort().join(', ')}`);
      }
    }

    const ok = issues.length === 0;
    const report = {
      ok,
      version: ctx.version,
      nodeVersion: process.version,
      platform: process.platform,
      timeZone: ctx.timeZone,
      paths: {
        transcriptRoot: ctx.transcriptRoot,
        dataDir: ctx.dataDir,
        livePath: store.livePath,
        turnsPath: store.turnsPath,
        indexPath: store.indexPath,
        pricesPath: pricingInfo?.path ?? null,
      },
      live: {
        present: live !== null,
        updatedAt: live?.updatedAt ?? null,
        age: liveAge,
        hasRateLimits: hasLimits,
      },
      pricing: pricingInfo,
      gatewayDetected: scanInfo.gatewayModels.length > 0 || Boolean(live?.gateway),
      gatewayModels: scanInfo.gatewayModels,
      syntheticCount: scanInfo.syntheticCount,
      estimatedModels: scanInfo.estimatedModels,
      unpricedModels: scanInfo.unpricedModels,
      fastModels: scanInfo.fastModels,
      transcriptFiles: scanInfo.fileCount,
      walkErrors: scanInfo.walkErrors,
      skippedMalformed: scanInfo.skippedMalformed,
      turnsCount: scanInfo.turnsCount,
      skippedTurnsMalformed: scanInfo.skippedTurnsMalformed,
      issues,
    };

    if (ctx.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(`TokenTally Doctor (v${ctx.version}, Node ${process.version}, ${ctx.timeZone})`);
      console.log(`  Transcripts: ${ctx.transcriptRoot} (${scanInfo.fileCount} files)`);
      console.log(`  Data dir:    ${ctx.dataDir}`);
      console.log(
        `  live.json:   ${live ? `${liveAge}, rate_limits: ${hasLimits ? 'present' : 'absent'}` : 'missing'}`
      );
      console.log(
        `  turns.jsonl: ${scanInfo.turnsCount} record(s), ${scanInfo.skippedTurnsMalformed} corrupt`
      );
      console.log(
        `  prices.json: ${pricingInfo ? `${pricingInfo.path} (asOf ${pricingInfo.asOf})` : 'missing'}`
      );
      console.log(
        `  Gateway:     ${report.gatewayDetected ? `detected (${scanInfo.gatewayModels.length} model(s))` : 'not detected'}`
      );
      console.log(`  Synthetic:   ${scanInfo.syntheticCount} row(s)`);
      console.log(`  Malformed:   ${scanInfo.skippedMalformed} line(s) skipped`);
      const list = (xs: string[]) => (xs.length > 0 ? xs.join(', ') : 'none');
      console.log(`  Estimated:   ${list(scanInfo.estimatedModels)}`);
      console.log(`  Unpriced:    ${list(scanInfo.unpricedModels)}`);
      console.log(
        `  Fast mode:   ${
          scanInfo.fastModels.length > 0
            ? `fast-rate rows for ${scanInfo.fastModels.join(', ')}`
            : 'fast mode not detected in transcripts; priced at standard rates'
        }`
      );
      if (issues.length > 0) {
        console.log('Issues:');
        for (const i of issues) console.log(`  - ${i}`);
      } else {
        console.log('All checks passed.');
      }
    }
    return scanInfo.walkErrors.length > 0 || !pricingInfo ? 1 : 0;
  }

  console.error(`Unknown command: ${command}`);
  return 2;
}
