// packages/core/dist/pricing.js
var ANTHROPIC_PREFIX = "claude-";
var SYNTHETIC_MODEL = "<synthetic>";
var TOKENS_PER_MILLION = 1e6;
function classifyModel(model) {
  if (model === SYNTHETIC_MODEL)
    return "synthetic";
  if (model.startsWith(ANTHROPIC_PREFIX))
    return "anthropic";
  return "gateway";
}
function priceForModel(pricing, model) {
  const modelKind = classifyModel(model);
  if (modelKind === "synthetic") {
    return { price: null, model, modelKind, gateway: false, status: "synthetic" };
  }
  if (modelKind === "gateway") {
    const gatewayPrice = pricing.models[model] ?? null;
    return { price: gatewayPrice, model, modelKind, gateway: true, status: "gateway" };
  }
  const unpriced = {
    price: null,
    model,
    modelKind,
    gateway: false,
    status: "unpriced"
  };
  const priced = (id2, status) => {
    const p = pricing.models[id2];
    return p && p.input !== null && p.output !== null ? { price: p, model, modelKind, gateway: false, status, matchedModel: id2 } : unpriced;
  };
  const id = model.toLowerCase().replace(/\[[^\]]*\]$/, "");
  if (id in pricing.models)
    return priced(id, "exact");
  const alias = pricing.aliases?.[id];
  if (alias)
    return priced(alias, "exact");
  const undated = id.replace(/[-@]\d{8}$/, "");
  if (undated !== id && undated in pricing.models)
    return priced(undated, "exact");
  const parsed = parseFamilyVersion(undated);
  const target = parsed ? pricing.familyFallbacks?.[parsed.family] : void 0;
  if (!parsed || !target)
    return unpriced;
  const isNewest = Object.keys(pricing.models).every((known) => {
    const k = parseFamilyVersion(known);
    return !k || k.family !== parsed.family || compareVersions(parsed.version, k.version) > 0;
  });
  return isNewest ? priced(target, "estimated") : unpriced;
}
function parseFamilyVersion(id) {
  const m = /^claude-([a-z]+)-(\d+(?:-\d+)*)$/.exec(id);
  if (!m?.[1] || !m[2])
    return null;
  return { family: m[1], version: m[2].split("-").map(Number) };
}
function compareVersions(a, b) {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0)
      return d;
  }
  return 0;
}
function activeTier(price, promptTokens, fast) {
  if (fast && price.fast)
    return price.fast;
  if (price.tierThresholdTokens !== void 0 && price.overTier && promptTokens > price.tierThresholdTokens) {
    return price.overTier;
  }
  return price;
}
function computeCostForResult(priceResult, usage, options = {}) {
  const excludedGateway = priceResult.gateway && !options.includeGateway;
  if (excludedGateway || priceResult.modelKind === "synthetic") {
    return {
      inputCost: 0,
      outputCost: 0,
      cacheCreationCost: 0,
      cacheReadCost: 0,
      totalCost: 0,
      currency: "USD",
      estimated: false,
      unpriced: false,
      excludedGateway
    };
  }
  const price = priceResult.price;
  if (!price || price.input === null || price.output === null) {
    return {
      inputCost: 0,
      outputCost: 0,
      cacheCreationCost: 0,
      cacheReadCost: 0,
      totalCost: 0,
      currency: "USD",
      estimated: false,
      unpriced: true,
      excludedGateway: false
    };
  }
  const promptTokens = usage.inputTokens + usage.cacheCreationTokens + usage.cacheReadTokens;
  const fast = options.speed === "fast" && price.fast !== void 0;
  const tier = activeTier(price, promptTokens, fast);
  const geoMult = options.inferenceGeo === "us" && price.usGeoMultiplier ? price.usGeoMultiplier : 1;
  const baseInput = tier.input ?? price.input;
  const inputRate = baseInput * geoMult;
  const outputRate = (tier.output ?? price.output) * geoMult;
  const cache5mRate = (tier.cacheWrite5m ?? baseInput * 1.25) * geoMult;
  const cache1hRate = (tier.cacheWrite1h ?? baseInput * 2) * geoMult;
  const cacheReadRate = (tier.cacheRead ?? baseInput * (price.cacheReadMultiplier ?? 0.1)) * geoMult;
  const hasSplit = usage.cacheCreation5mTokens > 0 || usage.cacheCreation1hTokens > 0;
  const c5m = hasSplit ? usage.cacheCreation5mTokens : usage.cacheCreationTokens;
  const c1h = hasSplit ? usage.cacheCreation1hTokens : 0;
  const inputCost = usage.inputTokens / TOKENS_PER_MILLION * inputRate;
  const outputCost = usage.outputTokens / TOKENS_PER_MILLION * outputRate;
  const cacheCreationCost = c5m / TOKENS_PER_MILLION * cache5mRate + c1h / TOKENS_PER_MILLION * cache1hRate;
  const cacheReadCost = usage.cacheReadTokens / TOKENS_PER_MILLION * cacheReadRate;
  return {
    inputCost,
    outputCost,
    cacheCreationCost,
    cacheReadCost,
    totalCost: inputCost + outputCost + cacheCreationCost + cacheReadCost,
    currency: "USD",
    estimated: priceResult.status === "estimated",
    unpriced: false,
    excludedGateway: false,
    fast
  };
}

// packages/core/dist/aggregator.js
function projectFromPath(sourcePath, cwd, transcriptRoot) {
  if (cwd) {
    const parts = cwd.replace(/\\/g, "/").split("/").filter(Boolean);
    const last = parts[parts.length - 1];
    if (last)
      return last;
  }
  if (sourcePath) {
    const normSrc = sourcePath.replace(/\\/g, "/");
    if (transcriptRoot) {
      const normRoot = transcriptRoot.replace(/\\/g, "/").replace(/\/+$/, "");
      if (normSrc.toLowerCase().startsWith(`${normRoot.toLowerCase()}/`)) {
        const rel = normSrc.slice(normRoot.length + 1);
        const firstSeg = rel.split("/")[0];
        if (firstSeg && !firstSeg.endsWith(".jsonl"))
          return firstSeg;
      }
    }
    const parts = normSrc.split("/").filter(Boolean);
    if (parts.length >= 2)
      return parts[parts.length - 2];
  }
  return "unknown";
}

// packages/core/dist/statusline.js
function effectiveWindow(window, nowSec) {
  if (!window || !Number.isFinite(window.used_percentage) || !Number.isFinite(window.resets_at)) {
    return null;
  }
  const expired = window.resets_at <= nowSec;
  return {
    usedPercentage: expired ? 0 : Math.max(0, Math.min(100, window.used_percentage)),
    resetsAt: window.resets_at,
    expired
  };
}
function renderBar(pct, cells = 8) {
  if (pct === null || !Number.isFinite(pct))
    return "\u2591".repeat(cells);
  const clamped = Math.max(0, Math.min(100, pct));
  const filled = Math.round(clamped / 100 * cells);
  return "\u2593".repeat(filled) + "\u2591".repeat(Math.max(0, cells - filled));
}
function thresholdLevel(pct, warnAt = 50, critAt = 80) {
  if (pct === null || !Number.isFinite(pct))
    return "unknown";
  if (pct >= critAt)
    return "crit";
  if (pct >= warnAt)
    return "warn";
  return "ok";
}
function formatTokensCompact(n) {
  const abs = Math.abs(n);
  if (abs >= 1e6)
    return `${(n / 1e6).toFixed(1).replace(/\.0$/, "")}M`;
  if (abs >= 1e3)
    return `${(n / 1e3).toFixed(abs >= 1e5 ? 0 : 1).replace(/\.0$/, "")}k`;
  return String(Math.round(n));
}
function formatUsd(usd) {
  if (usd > 0 && usd < 0.01)
    return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(2)}`;
}
function formatDurationShort(durationMs) {
  const totalSec = Math.max(0, Math.floor(durationMs / 1e3));
  if (totalSec < 60)
    return `${totalSec}s`;
  const totalMin = Math.floor(totalSec / 60);
  if (totalMin < 60)
    return `${totalMin}m`;
  const h2 = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return m === 0 ? `${h2}h` : `${h2}h${String(m).padStart(2, "0")}m`;
}
function formatCountdown(resetsAtSec, nowSec, timeZone) {
  const diffSec = Math.floor(resetsAtSec - nowSec);
  if (diffSec <= 0)
    return "reset";
  if (diffSec < 86400) {
    const h2 = Math.floor(diffSec / 3600);
    const m = Math.floor(diffSec % 3600 / 60);
    if (h2 > 0)
      return `${h2}h${String(m).padStart(2, "0")}m`;
    return `${Math.max(1, m)}m`;
  }
  const d = new Date(resetsAtSec * 1e3);
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone,
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  }).formatToParts(d);
  const get = (t) => fmt.find((p) => p.type === t)?.value ?? "";
  const hh = get("hour") === "24" ? "00" : get("hour");
  return `${get("weekday")} ${hh}:${get("minute")}`;
}
function formatAge(updatedAtIso, nowMs) {
  if (!updatedAtIso)
    return "no reading";
  const ts = new Date(updatedAtIso).getTime();
  if (!Number.isFinite(ts))
    return "unknown age";
  const mins = Math.floor((nowMs - ts) / 6e4);
  if (mins < 1)
    return "just now";
  if (mins < 60)
    return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24)
    return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}
function stripAnsi(str) {
  return str.replace(/\x1b\[[0-9;]*m/g, "");
}
function fitSegments(segments, maxColumns, sep = " \u2502 ") {
  if (!maxColumns || maxColumns <= 0)
    return segments.join(sep);
  const kept = [...segments];
  while (kept.length > 1 && stripAnsi(kept.join(sep)).length > maxColumns) {
    kept.pop();
  }
  return kept.join(sep);
}

// packages/core/prices.json
var prices_default = {
  unit: "usd_per_million_tokens",
  asOf: "2026-12-22",
  source: "https://platform.claude.com/docs/en/about-claude/pricing",
  models: {
    "claude-fable-5-2": {
      input: 8,
      output: 40,
      cacheWrite5m: 10,
      cacheWrite1h: 16,
      cacheRead: 0.2,
      usGeoMultiplier: 1.1,
      fast: {
        input: 16,
        output: 80,
        cacheWrite5m: 20,
        cacheWrite1h: 32,
        cacheRead: 0.4
      }
    },
    "claude-mythos-5-2": {
      input: 8,
      output: 40,
      cacheWrite5m: 10,
      cacheWrite1h: 16,
      cacheRead: 0.2,
      usGeoMultiplier: 1.1,
      fast: {
        input: 16,
        output: 80,
        cacheWrite5m: 20,
        cacheWrite1h: 32,
        cacheRead: 0.4
      }
    },
    "claude-fable-5-1": {
      input: 10,
      output: 50,
      cacheWrite5m: 12.5,
      cacheWrite1h: 20,
      cacheRead: 0.25,
      usGeoMultiplier: 1.1
    },
    "claude-mythos-5-1": {
      input: 10,
      output: 50,
      cacheWrite5m: 12.5,
      cacheWrite1h: 20,
      cacheRead: 0.25,
      usGeoMultiplier: 1.1
    },
    "claude-fable-5": {
      input: 10,
      output: 50,
      cacheWrite5m: 12.5,
      cacheWrite1h: 20,
      cacheRead: 1,
      usGeoMultiplier: 1.1
    },
    "claude-mythos-5": {
      input: 10,
      output: 50,
      cacheWrite5m: 12.5,
      cacheWrite1h: 20,
      cacheRead: 1,
      usGeoMultiplier: 1.1
    },
    "claude-opus-5-6": {
      input: 4,
      output: 20,
      cacheWrite5m: 5,
      cacheWrite1h: 8,
      cacheRead: 0.2,
      usGeoMultiplier: 1.1,
      fast: { input: 8, output: 40, cacheWrite5m: 10, cacheWrite1h: 16, cacheRead: 0.4 }
    },
    "claude-opus-5-5": {
      input: 4,
      output: 20,
      cacheWrite5m: 5,
      cacheWrite1h: 8,
      cacheRead: 0.2,
      usGeoMultiplier: 1.1,
      fast: { input: 8, output: 40, cacheWrite5m: 10, cacheWrite1h: 16, cacheRead: 0.4 }
    },
    "claude-opus-5": {
      input: 5,
      output: 25,
      cacheWrite5m: 6.25,
      cacheWrite1h: 10,
      cacheRead: 0.5,
      usGeoMultiplier: 1.1,
      fast: {
        input: 10,
        output: 50,
        cacheWrite5m: 12.5,
        cacheWrite1h: 20,
        cacheRead: 1
      }
    },
    "claude-opus-4-8": {
      input: 5,
      output: 25,
      cacheWrite5m: 6.25,
      cacheWrite1h: 10,
      cacheRead: 0.5,
      usGeoMultiplier: 1.1
    },
    "claude-opus-4-7": {
      input: 5,
      output: 25,
      cacheWrite5m: 6.25,
      cacheWrite1h: 10,
      cacheRead: 0.5,
      usGeoMultiplier: 1.1
    },
    "claude-opus-4-6": {
      input: 5,
      output: 25,
      cacheWrite5m: 6.25,
      cacheWrite1h: 10,
      cacheRead: 0.5,
      usGeoMultiplier: 1.1
    },
    "claude-opus-4-5": {
      input: 5,
      output: 25,
      cacheWrite5m: 6.25,
      cacheWrite1h: 10,
      cacheRead: 0.5,
      usGeoMultiplier: null
    },
    "claude-opus-4-1": {
      input: 15,
      output: 75,
      cacheWrite5m: 18.75,
      cacheWrite1h: 30,
      cacheRead: 1.5,
      usGeoMultiplier: null,
      unverifiedId: true
    },
    "claude-opus-4": {
      input: 15,
      output: 75,
      cacheWrite5m: 18.75,
      cacheWrite1h: 30,
      cacheRead: 1.5,
      usGeoMultiplier: null,
      unverifiedId: true
    },
    "claude-sonnet-5-6": {
      input: 2,
      output: 10,
      cacheWrite5m: 2.5,
      cacheWrite1h: 4,
      cacheRead: 0.1,
      usGeoMultiplier: 1.1
    },
    "claude-sonnet-5-5": {
      input: 2,
      output: 10,
      cacheWrite5m: 2.5,
      cacheWrite1h: 4,
      cacheRead: 0.1,
      usGeoMultiplier: 1.1
    },
    "claude-sonnet-5": {
      input: 2,
      output: 10,
      cacheWrite5m: 2.5,
      cacheWrite1h: 4,
      cacheRead: 0.2,
      usGeoMultiplier: 1.1
    },
    "claude-sonnet-4-6": {
      input: 3,
      output: 15,
      cacheWrite5m: 3.75,
      cacheWrite1h: 6,
      cacheRead: 0.3,
      usGeoMultiplier: 1.1
    },
    "claude-sonnet-4-5": {
      input: 3,
      output: 15,
      cacheWrite5m: 3.75,
      cacheWrite1h: 6,
      cacheRead: 0.3,
      usGeoMultiplier: null
    },
    "claude-sonnet-4": {
      input: 3,
      output: 15,
      cacheWrite5m: 3.75,
      cacheWrite1h: 6,
      cacheRead: 0.3,
      usGeoMultiplier: null,
      unverifiedId: true
    },
    "claude-haiku-5-5": {
      input: 0.1,
      output: 0.5,
      cacheWrite5m: 0.125,
      cacheWrite1h: 0.2,
      cacheRead: 0.01,
      usGeoMultiplier: 1.1,
      tierThresholdTokens: 1e5,
      overTier: {
        input: 0.5,
        output: 2.5,
        cacheWrite5m: 0.625,
        cacheWrite1h: 1,
        cacheRead: 0.05
      }
    },
    "claude-haiku-4-5": {
      input: 1,
      output: 5,
      cacheWrite5m: 1.25,
      cacheWrite1h: 2,
      cacheRead: 0.1,
      usGeoMultiplier: null
    }
  },
  aliases: {
    "claude-opus-4-5-20251101": "claude-opus-4-5",
    "claude-opus-4-1-20250805": "claude-opus-4-1",
    "claude-opus-4-20250514": "claude-opus-4",
    "claude-sonnet-4-5-20250929": "claude-sonnet-4-5",
    "claude-sonnet-4-20250514": "claude-sonnet-4",
    "claude-haiku-4-5-20251001": "claude-haiku-4-5"
  },
  familyFallbacks: {
    fable: "claude-fable-5-2",
    mythos: "claude-mythos-5-2",
    opus: "claude-opus-5-6",
    sonnet: "claude-sonnet-5-6",
    haiku: "claude-haiku-5-5"
  }
};

// plugin/hooks/core-logic.ts
var PRICING = prices_default;
function emptyBucket() {
  return { input: 0, output: 0, cacheCreate: 0, cacheRead: 0 };
}
function createSessionState(sessionId = "session", cwd = "") {
  return {
    sessionId,
    cwd,
    main: emptyBucket(),
    subagent: emptyBucket(),
    turns: 0,
    agentDurationMs: 0,
    lastTurnCostUsd: null,
    lastModel: "unknown",
    lastGateway: false,
    sessionCostUsd: 0,
    live: null,
    bandMode: "compact",
    toastsFired: {}
  };
}
function recordStepUsage(state, usage, agentId, modelOverride) {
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
    totalTokens: inp + out + cc + cr
  });
  if (!cost.excludedGateway && !cost.unpriced && pr.modelKind !== "synthetic") {
    state.sessionCostUsd += cost.totalCost;
  }
}
function recordTurnComplete(state, input) {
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
    totalTokens: inp + out + cc + cr
  });
  state.lastModel = model;
  state.lastGateway = modelKind === "gateway";
  state.lastTurnCostUsd = cost.excludedGateway || cost.unpriced || modelKind === "synthetic" ? null : cost.totalCost;
  return {
    schemaVersion: 1,
    timestamp: input.nowIso ?? (/* @__PURE__ */ new Date()).toISOString(),
    session_id: state.sessionId,
    project: projectFromPath(void 0, state.cwd || void 0),
    model,
    modelKind,
    gateway: modelKind === "gateway",
    isSubagent: Boolean(input.agentId),
    agentId: input.agentId,
    reason: input.reason,
    durationMs,
    usage: {
      inputTokens: inp,
      outputTokens: out,
      cacheCreationTokens: cc,
      cacheReadTokens: cr
    },
    costUsd: state.lastTurnCostUsd,
    estimated: cost.estimated
  };
}
function parseLiveJson(raw) {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    return parsed;
  } catch {
    return null;
  }
}
function evaluateThresholdToasts(memory, live, nowSec) {
  const toasts = [];
  const next = { ...memory };
  let changed = false;
  const check = (key, label, win) => {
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
  check("five_hour", "5-hour limit", live?.rate_limits?.five_hour);
  check("seven_day", "weekly limit", live?.rate_limits?.seven_day);
  return { toasts, updated: next, changed };
}
function totalTokens(b) {
  return b.input + b.output + b.cacheCreate + b.cacheRead;
}
function levelColor(pct) {
  const lvl = thresholdLevel(pct);
  if (lvl === "crit") return "red";
  if (lvl === "warn") return "yellow";
  if (lvl === "ok") return "green";
  return void 0;
}
function formatBandRows(state, bodyColumns, nowMs = Date.now()) {
  if (state.bandMode === "off") return [];
  const nowSec = Math.floor(nowMs / 1e3);
  const cols = bodyColumns > 0 ? bodyColumns : 80;
  const fmtWin = (label, w) => {
    const eff = effectiveWindow(w, nowSec);
    if (!eff) return { text: `${label} --`, color: "gray" };
    if (eff.expired) return { text: `${label} ${renderBar(0)} 0% \u21BA reset`, color: "green" };
    return {
      text: `${label} ${renderBar(eff.usedPercentage)} ${Math.floor(eff.usedPercentage)}% \u21BA ${formatCountdown(eff.resetsAt, nowSec)}`,
      color: levelColor(eff.usedPercentage)
    };
  };
  const limits = state.live?.rate_limits;
  const row1Raw = !limits?.five_hour && !limits?.seven_day ? [{ text: "5h --  wk --", color: "gray" }] : [fmtWin("5h", limits.five_hour), fmtWin("wk", limits.seven_day)];
  const inTok = state.main.input + state.subagent.input;
  const outTok = state.main.output + state.subagent.output;
  row1Raw.push({ text: `\u2191${formatTokensCompact(inTok)} \u2193${formatTokensCompact(outTok)}` });
  const isGw = state.lastGateway || Boolean(state.live?.gateway);
  const liveCost = state.live?.cost?.total_cost_usd;
  const costVal = liveCost !== void 0 && liveCost > 0 ? liveCost : state.sessionCostUsd;
  row1Raw.push({ text: isGw ? "gateway" : formatUsd(costVal), color: isGw ? "gray" : void 0 });
  row1Raw.push({ text: `agent ${formatDurationShort(state.agentDurationMs)}` });
  const fittedRow1Text = fitSegments(
    row1Raw.map((s) => s.text),
    cols
  );
  const row1Count = fittedRow1Text.split(" \u2502 ").length;
  const rows = [row1Raw.slice(0, row1Count)];
  if (state.bandMode === "detail") {
    const cacheCreate = state.main.cacheCreate + state.subagent.cacheCreate;
    const cacheRead = state.main.cacheRead + state.subagent.cacheRead;
    const subTotal = totalTokens(state.subagent);
    const row2Raw = [
      {
        text: `cache+ ${formatTokensCompact(cacheCreate)} cache\u21BB ${formatTokensCompact(cacheRead)}`,
        color: "gray"
      },
      { text: `turns ${state.turns}`, color: "gray" },
      {
        text: `last ${state.lastTurnCostUsd !== null ? formatUsd(state.lastTurnCostUsd) : isGw ? "gateway" : "--"}`,
        color: "gray"
      }
    ];
    if (subTotal > 0) {
      row2Raw.push({ text: `sub ${formatTokensCompact(subTotal)}`, color: "gray" });
    }
    if (state.live?.updatedAt) {
      const ageMs = nowMs - new Date(state.live.updatedAt).getTime();
      if (Number.isFinite(ageMs) && ageMs >= 5 * 6e4) {
        row2Raw.push({ text: `as of ${formatAge(state.live.updatedAt, nowMs)}`, color: "yellow" });
      }
    }
    const fittedRow2Text = fitSegments(
      row2Raw.map((s) => s.text),
      cols
    );
    const row2Count = fittedRow2Text.split(" \u2502 ").length;
    rows.push(row2Raw.slice(0, row2Count));
  }
  return rows;
}
function bandFingerprint(state, bodyColumns, nowMs = Date.now()) {
  return JSON.stringify(formatBandRows(state, bodyColumns, nowMs));
}
function parseBandModeArg(rawArgs) {
  const tokens = rawArgs.trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return { kind: "report" };
  if (tokens[0] === "band" && tokens.length === 2) {
    const mode = tokens[1];
    if (mode === "compact" || mode === "detail" || mode === "off") {
      return { kind: "band", mode };
    }
  }
  return { kind: "error", message: "Usage: /tally  |  /tally band compact|detail|off" };
}
function formatSlashReport(state, nowMs = Date.now()) {
  const nowSec = Math.floor(nowMs / 1e3);
  const fh = effectiveWindow(state.live?.rate_limits?.five_hour, nowSec);
  const wk = effectiveWindow(state.live?.rate_limits?.seven_day, nowSec);
  const fmtLimit = (label, w) => {
    if (!w) return `${label}: --`;
    if (w.expired) return `${label}: 0% (reset)`;
    return `${label}: ${Math.floor(w.usedPercentage)}% (resets in ${formatCountdown(w.resetsAt, nowSec)})`;
  };
  const age = state.live?.updatedAt ? ` (as of ${formatAge(state.live.updatedAt, nowMs)})` : "";
  const mainTotal = totalTokens(state.main);
  const subTotal = totalTokens(state.subagent);
  const isGw = state.lastGateway || Boolean(state.live?.gateway);
  const costVal = state.live?.cost?.total_cost_usd && state.live.cost.total_cost_usd > 0 ? state.live.cost.total_cost_usd : state.sessionCostUsd;
  return [
    `TokenTally Session Summary (band: ${state.bandMode})`,
    `Limits${age}: ${fmtLimit("5h", fh)} | ${fmtLimit("wk", wk)}`,
    `Main tokens: ${formatTokensCompact(mainTotal)} (in ${formatTokensCompact(state.main.input)} / out ${formatTokensCompact(state.main.output)} / cache+ ${formatTokensCompact(state.main.cacheCreate)} / cache\u21BB ${formatTokensCompact(state.main.cacheRead)})`,
    `Subagent tokens: ${formatTokensCompact(subTotal)}`,
    `Turns: ${state.turns} | Agent time: ${formatDurationShort(state.agentDurationMs)}`,
    `API-equivalent value: ${isGw ? "gateway (excluded)" : formatUsd(costVal)}`,
    `Last turn: ${state.lastTurnCostUsd !== null ? formatUsd(state.lastTurnCostUsd) : isGw ? "gateway" : "--"}`,
    "Tip: run `tally today` or `tally week` for full local transcript history."
  ].join("\n");
}

// plugin/hooks/register.tsx
var STORE_BAND_MODE = "tokentally.bandMode";
var STORE_TOASTS = "tokentally.toastsFired";
var POLL_MS = 5e3;
function joinPath(base, ...parts) {
  const sep = base.includes("\\") ? "\\" : "/";
  return [base.replace(/[\\/]+$/, ""), ...parts].join(sep);
}
function safely(fn) {
  try {
    const r = fn();
    if (r && typeof r.then === "function") {
      r.then(void 0, () => void 0);
    }
  } catch {
  }
}
function safeInvalidate($) {
  safely(() => $.ui.invalidate("ui.render"));
}
function safeToast($, text) {
  safely(() => $.ui.toast(text));
}
async function nowOf($) {
  try {
    return await $.clock.now();
  } catch {
    return Date.now();
  }
}
async function sessionIdOf($) {
  try {
    const id = await $.session.id();
    return typeof id === "string" && id.length > 0 ? id : null;
  } catch {
    return null;
  }
}
async function dataDirOf($) {
  const overrideDir = await $.env.get("TOKENTALLY_DATA_DIR").catch(() => void 0);
  const home = await $.env.get("HOME").catch(() => void 0) || await $.env.get("USERPROFILE").catch(() => void 0);
  return overrideDir || (home ? joinPath(home, ".tokentally") : null);
}
async function syncSession(state, $) {
  const id = await sessionIdOf($);
  if (!id || id === state.sessionId) return;
  const keep = {
    cwd: state.cwd,
    live: state.live,
    bandMode: state.bandMode,
    toastsFired: state.toastsFired
  };
  Object.assign(state, createSessionState(id, keep.cwd), keep);
}
async function refreshLiveAndToasts(state, $, dataDir, nowMs) {
  const raw = await $.fs.read(joinPath(dataDir, "live.json")).catch(() => null);
  state.live = parseLiveJson(raw);
  const check = evaluateThresholdToasts(state.toastsFired, state.live, Math.floor(nowMs / 1e3));
  if (check.changed) {
    state.toastsFired = check.updated;
    await $.store.set(STORE_TOASTS, check.updated).catch(() => void 0);
  }
  for (const msg of check.toasts) safeToast($, msg);
}
function register(on) {
  const state = createSessionState();
  let lastFingerprint = "";
  let poll = null;
  on(
    "session.start",
    async ($, e, next) => {
      if (e?.cwd) state.cwd = e.cwd;
      const id = await sessionIdOf($);
      if (id) state.sessionId = id;
      const storedMode = await $.store.get(STORE_BAND_MODE).catch(() => void 0);
      if (storedMode === "compact" || storedMode === "detail" || storedMode === "off") {
        state.bandMode = storedMode;
      }
      const storedToasts = await $.store.get(STORE_TOASTS).catch(() => void 0);
      if (storedToasts && typeof storedToasts === "object") {
        state.toastsFired = storedToasts;
      }
      await $.command.register({
        name: "tally",
        description: "Show TokenTally usage summary or toggle band: /tally band compact|detail|off"
      }).catch((err) => {
        safeToast(
          $,
          `TokenTally: the /tally command couldn't be registered: ${err instanceof Error ? err.message : String(err)}`
        );
      });
      const dataDir = await dataDirOf($);
      if (dataDir) {
        const nowMs = await nowOf($);
        await refreshLiveAndToasts(state, $, dataDir, nowMs);
        lastFingerprint = bandFingerprint(state, 120, nowMs);
        safeInvalidate($);
      }
      poll?.cancel();
      poll = $.clock.every(POLL_MS, async () => {
        try {
          const dir = await dataDirOf($);
          if (!dir) return;
          const nowMs = await nowOf($);
          await refreshLiveAndToasts(state, $, dir, nowMs);
          const fp = bandFingerprint(state, 120, nowMs);
          if (fp !== lastFingerprint) {
            lastFingerprint = fp;
            safeInvalidate($);
          }
        } catch {
        }
      });
      return next(e);
    }
  );
  on(
    "turn.step",
    async function* ($, e, next) {
      await syncSession(state, $);
      const result = yield* next(e);
      if (result?.usage) {
        recordStepUsage(state, result.usage, e?.agentId, e?.model);
        const fp = bandFingerprint(state, 120, await nowOf($));
        if (fp !== lastFingerprint) {
          lastFingerprint = fp;
          safeInvalidate($);
        }
      }
      return result;
    }
  );
  on(
    "turn.complete",
    async ($, e, next) => {
      await syncSession(state, $);
      const nowMs = await nowOf($);
      const record = recordTurnComplete(state, {
        durationMs: e?.durationMs,
        usage: e?.usage,
        reason: e?.reason,
        cwd: e?.cwd,
        agentId: e?.agentId,
        nowIso: new Date(nowMs).toISOString()
      });
      const dataDir = await dataDirOf($);
      if (dataDir) {
        try {
          const turnsPath = joinPath(dataDir, "turns.jsonl");
          const existing = await $.fs.read(turnsPath).catch(async () => await $.fs.exists(turnsPath).catch(() => true) ? null : "");
          if (existing !== null) {
            await $.fs.write(turnsPath, `${existing}${JSON.stringify(record)}
`);
          }
        } catch {
        }
        await refreshLiveAndToasts(state, $, dataDir, nowMs);
      }
      lastFingerprint = bandFingerprint(state, 120, nowMs);
      safeInvalidate($);
      return next(e);
    }
  );
  on(
    "ui.render",
    { component: "AbovePrompt" },
    async ($, e, next) => {
      if (state.bandMode === "off") {
        return next(e);
      }
      const cols = e?.props?.bodyColumns ?? 80;
      const rows = formatBandRows(state, cols, await nowOf($));
      if (rows.length === 0) return next(e);
      const { Box, Text } = $.ui.resolve(e);
      const B = Box;
      const T = Text;
      return /* @__PURE__ */ h(B, { flexDirection: "column" }, rows.map((segments) => /* @__PURE__ */ h(B, { key: segments.map((s) => s.text).join("|"), flexDirection: "row", gap: 1 }, segments.map((seg, segIdx) => /* @__PURE__ */ h(T, { key: seg.text, color: seg.color }, segIdx > 0 ? `\u2502 ${seg.text}` : seg.text)))));
    }
  );
  on("command.run", { command: "tally" }, async ($, e) => {
    try {
      const parsed = parseBandModeArg(typeof e?.args === "string" ? e.args : "");
      if (parsed.kind === "error") {
        return { text: parsed.message };
      }
      if (parsed.kind === "band") {
        state.bandMode = parsed.mode;
        await $.store.set(STORE_BAND_MODE, parsed.mode).catch(() => void 0);
        lastFingerprint = bandFingerprint(state, 120, await nowOf($));
        safeInvalidate($);
        return { text: `TokenTally band mode set to ${parsed.mode}.` };
      }
      const dataDir = await dataDirOf($);
      if (dataDir) {
        const raw = await $.fs.read(joinPath(dataDir, "live.json")).catch(() => null);
        state.live = parseLiveJson(raw);
      }
      return { text: formatSlashReport(state, await nowOf($)) };
    } catch (err) {
      return { text: `TokenTally error: ${err instanceof Error ? err.message : String(err)}` };
    }
  });
}
export {
  register
};
