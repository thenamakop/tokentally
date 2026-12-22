import type { ModelKind, Price, PriceStatus, Pricing, TierPrice, Usage } from './types.js';

export interface PriceResult {
  readonly price: Price | null;
  readonly model: string;
  readonly modelKind: ModelKind;
  readonly gateway: boolean;
  readonly status: PriceStatus;
  readonly matchedModel?: string;
}

const ANTHROPIC_PREFIX = 'claude-';
const SYNTHETIC_MODEL = '<synthetic>';
const TOKENS_PER_MILLION = 1_000_000;

export function classifyModel(model: string): ModelKind {
  if (model === SYNTHETIC_MODEL) return 'synthetic';
  if (model.startsWith(ANTHROPIC_PREFIX)) return 'anthropic';
  return 'gateway';
}

export function isSyntheticModel(model: string): boolean {
  return classifyModel(model) === 'synthetic';
}

/**
 * Direct Anthropic model ids start with `claude-`.
 * Gateway-routed names (including `anthropic/...` router aliases) are classified as `gateway`
 * so their tokens still count while API-equivalent value excludes them unless opted in.
 */
export function isAnthropicModel(model: string): boolean {
  return classifyModel(model) === 'anthropic';
}

export function priceForModel(pricing: Pricing, model: string): PriceResult {
  const modelKind = classifyModel(model);
  if (modelKind === 'synthetic') {
    return { price: null, model, modelKind, gateway: false, status: 'synthetic' };
  }
  if (modelKind === 'gateway') {
    const gatewayPrice = pricing.models[model] ?? null;
    return { price: gatewayPrice, model, modelKind, gateway: true, status: 'gateway' };
  }

  const unpriced: PriceResult = {
    price: null,
    model,
    modelKind,
    gateway: false,
    status: 'unpriced',
  };
  const priced = (id: string, status: PriceStatus): PriceResult => {
    const p = pricing.models[id];
    return p && p.input !== null && p.output !== null
      ? { price: p, model, modelKind, gateway: false, status, matchedModel: id }
      : unpriced;
  };

  // 1. lowercase, drop a trailing context tag such as `[1m]`
  const id = model.toLowerCase().replace(/\[[^\]]*\]$/, '');
  // 2. exact id, 3. alias map (dated snapshot ids)
  if (id in pricing.models) return priced(id, 'exact');
  const alias = pricing.aliases?.[id];
  if (alias) return priced(alias, 'exact');
  // 4. strip a trailing snapshot date (`-YYYYMMDD`, or Vertex `@YYYYMMDD`) and retry exact
  const undated = id.replace(/[-@]\d{8}$/, '');
  if (undated !== id && undated in pricing.models) return priced(undated, 'exact');

  // 5. family rule: only a version newer than every known one borrows the newest price
  const parsed = parseFamilyVersion(undated);
  const target = parsed ? pricing.familyFallbacks?.[parsed.family] : undefined;
  if (!parsed || !target) return unpriced;
  const isNewest = Object.keys(pricing.models).every((known) => {
    const k = parseFamilyVersion(known);
    return !k || k.family !== parsed.family || compareVersions(parsed.version, k.version) > 0;
  });
  return isNewest ? priced(target, 'estimated') : unpriced;
}

interface FamilyVersion {
  readonly family: string;
  readonly version: readonly number[];
}

/** `claude-opus-5-5` -> { family: 'opus', version: [5, 5] }; anything else -> null. */
export function parseFamilyVersion(id: string): FamilyVersion | null {
  const m = /^claude-([a-z]+)-(\d+(?:-\d+)*)$/.exec(id);
  if (!m?.[1] || !m[2]) return null;
  return { family: m[1], version: m[2].split('-').map(Number) };
}

/** Numeric compare with zero padding, so `[5]` equals `[5, 0]` and is below `[5, 2]`. */
export function compareVersions(a: readonly number[], b: readonly number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

function activeTier(price: Price, promptTokens: number, fast: boolean): TierPrice {
  if (fast && price.fast) return price.fast;
  if (
    price.tierThresholdTokens !== undefined &&
    price.overTier &&
    promptTokens > price.tierThresholdTokens
  ) {
    return price.overTier;
  }
  return price;
}

export interface ComputeCostOptions {
  readonly inferenceGeo?: string;
  readonly speed?: string;
  readonly includeGateway?: boolean;
}

export function computeCostForResult(
  priceResult: PriceResult,
  usage: Usage,
  options: ComputeCostOptions = {}
) {
  const excludedGateway = priceResult.gateway && !options.includeGateway;
  if (excludedGateway || priceResult.modelKind === 'synthetic') {
    return {
      inputCost: 0,
      outputCost: 0,
      cacheCreationCost: 0,
      cacheReadCost: 0,
      totalCost: 0,
      currency: 'USD' as const,
      estimated: false,
      unpriced: false,
      excludedGateway,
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
      currency: 'USD' as const,
      estimated: false,
      unpriced: true,
      excludedGateway: false,
    };
  }

  const promptTokens = usage.inputTokens + usage.cacheCreationTokens + usage.cacheReadTokens;
  const fast = options.speed === 'fast' && price.fast !== undefined;
  const tier = activeTier(price, promptTokens, fast);
  const geoMult =
    options.inferenceGeo === 'us' && price.usGeoMultiplier ? price.usGeoMultiplier : 1;

  // Base rates first (fallbacks use the un-multiplied input), then geo exactly once per category.
  const baseInput = tier.input ?? price.input;
  const inputRate = baseInput * geoMult;
  const outputRate = (tier.output ?? price.output) * geoMult;
  const cache5mRate = (tier.cacheWrite5m ?? baseInput * 1.25) * geoMult;
  const cache1hRate = (tier.cacheWrite1h ?? baseInput * 2) * geoMult;
  const cacheReadRate =
    (tier.cacheRead ?? baseInput * (price.cacheReadMultiplier ?? 0.1)) * geoMult;

  const hasSplit = usage.cacheCreation5mTokens > 0 || usage.cacheCreation1hTokens > 0;
  const c5m = hasSplit ? usage.cacheCreation5mTokens : usage.cacheCreationTokens;
  const c1h = hasSplit ? usage.cacheCreation1hTokens : 0;

  const inputCost = (usage.inputTokens / TOKENS_PER_MILLION) * inputRate;
  const outputCost = (usage.outputTokens / TOKENS_PER_MILLION) * outputRate;
  const cacheCreationCost =
    (c5m / TOKENS_PER_MILLION) * cache5mRate + (c1h / TOKENS_PER_MILLION) * cache1hRate;
  const cacheReadCost = (usage.cacheReadTokens / TOKENS_PER_MILLION) * cacheReadRate;

  return {
    inputCost,
    outputCost,
    cacheCreationCost,
    cacheReadCost,
    totalCost: inputCost + outputCost + cacheCreationCost + cacheReadCost,
    currency: 'USD' as const,
    estimated: priceResult.status === 'estimated',
    unpriced: false,
    excludedGateway: false,
    fast,
  };
}
