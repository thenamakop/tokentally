import { beforeAll, describe, expect, it } from 'vitest';
import {
  classifyModel,
  compareVersions,
  computeCostForResult,
  isAnthropicModel,
  isSyntheticModel,
  parseFamilyVersion,
  priceForModel,
} from './pricing.js';
import { loadDefaultPricing } from './store.js';
import type { Pricing, Usage } from './types.js';

function makeUsage(partial: Partial<Usage> = {}): Usage {
  const inputTokens = partial.inputTokens ?? 0;
  const outputTokens = partial.outputTokens ?? 0;
  const cacheCreationTokens = partial.cacheCreationTokens ?? 0;
  const cacheCreation5mTokens = partial.cacheCreation5mTokens ?? 0;
  const cacheCreation1hTokens = partial.cacheCreation1hTokens ?? 0;
  const cacheReadTokens = partial.cacheReadTokens ?? 0;
  return {
    inputTokens,
    outputTokens,
    cacheCreationTokens,
    cacheCreation5mTokens,
    cacheCreation1hTokens,
    cacheReadTokens,
    totalTokens: inputTokens + outputTokens + cacheCreationTokens + cacheReadTokens,
  };
}

describe('pricing', () => {
  let pricing: Pricing;

  beforeAll(async () => {
    pricing = (await loadDefaultPricing()).pricing;
  });

  it('loads bundled pricing in USD per million tokens', () => {
    expect(pricing.unit).toBe('usd_per_million_tokens');
    expect(pricing.models['claude-opus-5-5']?.input).toBe(4);
    expect(pricing.models['claude-sonnet-5-5']?.input).toBe(2);
    expect(pricing.models['claude-haiku-5-5']?.input).toBe(0.1);
  });

  it('classifies anthropic, synthetic, and gateway models accurately', () => {
    expect(classifyModel('claude-opus-5-5')).toBe('anthropic');
    expect(isAnthropicModel('claude-sonnet-5-5')).toBe(true);
    expect(classifyModel('<synthetic>')).toBe('synthetic');
    expect(isSyntheticModel('<synthetic>')).toBe(true);
    expect(classifyModel('gemini-3-flash-preview')).toBe('gateway');
    expect(classifyModel('anthropic/claude-opus-5-5')).toBe('gateway');
    expect(isAnthropicModel('gpt-5.6-luna')).toBe(false);
  });

  it('handles exact, family-fallback estimated, unpriced, null, synthetic, and gateway models', () => {
    expect(priceForModel(pricing, 'claude-opus-5-5').status).toBe('exact');
    expect(priceForModel(pricing, 'claude-sonnet-6')).toMatchObject({
      status: 'estimated',
      matchedModel: 'claude-sonnet-5-6',
      gateway: false,
    });
    // substring matching is gone: no numeric version means no family estimate
    expect(priceForModel(pricing, 'claude-sonnet-future-99').status).toBe('unpriced');
    expect(priceForModel(pricing, 'claude-unknown-experimental')).toMatchObject({
      status: 'unpriced',
      price: null,
    });
    expect(priceForModel(pricing, '<synthetic>')).toMatchObject({
      status: 'synthetic',
      gateway: false,
    });
    expect(priceForModel(pricing, 'openrouter/free')).toMatchObject({
      status: 'gateway',
      gateway: true,
    });

    const nullPricing: Pricing = {
      ...pricing,
      models: { 'claude-test-null': null },
    };
    expect(priceForModel(nullPricing, 'claude-test-null')).toMatchObject({
      status: 'unpriced',
      price: null,
    });
  });

  it('computes 5m/1h cache writes, Haiku >100k tier, us geo multiplier, and gateway exclusion', () => {
    const opus = priceForModel(pricing, 'claude-opus-5-5');
    const c1 = computeCostForResult(
      opus,
      makeUsage({
        inputTokens: 1_000_000,
        outputTokens: 100_000,
        cacheCreationTokens: 200_000,
        cacheCreation5mTokens: 100_000,
        cacheCreation1hTokens: 100_000,
        cacheReadTokens: 1_000_000,
      })
    );
    // 4 + 2 + (0.5 + 0.8) + 0.2 = 7.5
    expect(c1.totalCost).toBeCloseTo(7.5, 6);
    expect(c1.excludedGateway).toBe(false);

    const cGeo = computeCostForResult(opus, makeUsage({ inputTokens: 1_000_000 }), {
      inferenceGeo: 'us',
    });
    expect(cGeo.inputCost).toBeCloseTo(4.4, 6);

    const haiku = priceForModel(pricing, 'claude-haiku-5-5');
    const under = computeCostForResult(haiku, makeUsage({ inputTokens: 50_000 }));
    const over = computeCostForResult(haiku, makeUsage({ inputTokens: 200_000 }));
    expect(under.inputCost).toBeCloseTo(0.005, 6);
    expect(over.inputCost).toBeCloseTo(0.1, 6);

    const gw = priceForModel(pricing, 'gemini-3-flash-preview');
    const gwCost = computeCostForResult(gw, makeUsage({ inputTokens: 100_000 }));
    expect(gwCost.excludedGateway).toBe(true);
    expect(gwCost.totalCost).toBe(0);

    const gwIncluded = computeCostForResult(gw, makeUsage({ inputTokens: 100_000 }), {
      includeGateway: true,
    });
    expect(gwIncluded.excludedGateway).toBe(false);
    expect(gwIncluded.unpriced).toBe(true);

    const syn = priceForModel(pricing, '<synthetic>');
    expect(computeCostForResult(syn, makeUsage({ inputTokens: 100 })).totalCost).toBe(0);
  });

  it('every familyFallbacks target is the highest known version of its family', () => {
    for (const [family, target] of Object.entries(pricing.familyFallbacks ?? {})) {
      const t = parseFamilyVersion(target);
      expect(t?.family).toBe(family);
      for (const id of Object.keys(pricing.models)) {
        const k = parseFamilyVersion(id);
        if (k?.family === family && t)
          expect(compareVersions(t.version, k.version)).toBeGreaterThanOrEqual(0);
      }
    }
  });

  it('parses family versions and compares them with zero padding', () => {
    expect(parseFamilyVersion('claude-opus-5-5')).toEqual({ family: 'opus', version: [5, 5] });
    expect(parseFamilyVersion('claude-3-5-sonnet')).toBeNull();
    expect(compareVersions([5], [5, 0])).toBe(0);
    expect(compareVersions([5], [5, 2])).toBeLessThan(0);
    expect(compareVersions([5, 6], [5, 5])).toBeGreaterThan(0);
  });

  it('falls back on the un-multiplied input rate and applies US geo once, honouring cacheReadMultiplier', () => {
    const partial: Pricing = {
      ...pricing,
      models: {
        'claude-test-9': {
          input: 10,
          output: 50,
          usGeoMultiplier: 1.1,
          cacheReadMultiplier: 0.025,
        },
      },
    };
    const r = priceForModel(partial, 'claude-test-9');
    const c = computeCostForResult(
      r,
      makeUsage({
        cacheCreationTokens: 2_000_000,
        cacheCreation5mTokens: 1_000_000,
        cacheCreation1hTokens: 1_000_000,
        cacheReadTokens: 1_000_000,
      }),
      { inferenceGeo: 'us' }
    );
    // 5m 12.5*1.1 + 1h 20*1.1 = 35.75; read 0.25*1.1 = 0.275 (not 1.21x)
    expect(c.cacheCreationCost).toBeCloseTo(35.75, 6);
    expect(c.cacheReadCost).toBeCloseTo(0.275, 6);
    expect(c.fast).toBe(false);
  });

  it('ignores US geo for models with a null multiplier and flags fast-rate rows', () => {
    const opus45 = priceForModel(pricing, 'claude-opus-4-5');
    expect(
      computeCostForResult(opus45, makeUsage({ inputTokens: 1_000_000 }), { inferenceGeo: 'us' })
        .inputCost
    ).toBeCloseTo(5, 6);
    const opus = priceForModel(pricing, 'claude-opus-5-5');
    const fast = computeCostForResult(opus, makeUsage({ outputTokens: 1_000_000 }), {
      speed: 'fast',
    });
    expect(fast.fast).toBe(true);
    expect(fast.outputCost).toBeCloseTo(40, 6);
  });
});
