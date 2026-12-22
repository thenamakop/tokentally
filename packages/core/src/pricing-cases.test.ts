import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { aggregate } from './aggregator.js';
import { loadDefaultPricing } from './store.js';
import type { PriceStatus, Pricing, TranscriptUsage } from './types.js';

interface PricingCase {
  readonly name: string;
  readonly model: string;
  readonly usage: TranscriptUsage;
  readonly includeGateway: boolean;
  readonly expectedValue: number;
  readonly expectedTag: PriceStatus;
}

// Same file the Rust widget's pricing_parity_with_core test embeds with include_str!.
const { cases } = JSON.parse(
  readFileSync(new URL('../test-fixtures/pricing-cases.json', import.meta.url), 'utf8')
) as { cases: PricingCase[] };

describe('shared pricing cases (parity with the Rust widget)', () => {
  let pricing: Pricing;

  beforeAll(async () => {
    pricing = (await loadDefaultPricing()).pricing;
  });

  it('has cases to run', () => {
    expect(cases.length).toBeGreaterThan(0);
  });

  it.each(cases)('$name', (c) => {
    const [row] = aggregate(
      [{ message: { model: c.model, usage: c.usage }, timestamp: '2026-12-21T00:00:00.000Z' }],
      pricing,
      { includeGateway: c.includeGateway, timeZone: 'UTC' }
    );
    expect(row?.priceStatus).toBe(c.expectedTag);
    expect(Math.abs((row?.cost.totalCost ?? Number.NaN) - c.expectedValue)).toBeLessThan(5e-7);
  });
});
