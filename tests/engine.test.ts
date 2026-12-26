import { describe, expect, it } from 'vitest';
import { generateProposal } from '../src/core/engine';
import { EXAMPLE_NAMES, FIXED_NOW, example } from './helpers';

const gen = (input: unknown) => generateProposal(input, { now: FIXED_NOW });

describe('generateProposal', () => {
  it('returns three distinct options by default, led by the recommended design', () => {
    const p = gen({});
    expect(p.options).toHaveLength(3);
    expect(p.options.map((o) => o.letter)).toEqual(['A', 'B', 'C']);
    expect(p.options[0]!.role).toBe('recommended');
    const keys = p.options.map((o) => `${o.provider.id}:${o.pattern.id}`);
    expect(new Set(keys).size).toBe(3);
    expect(p.evaluated).toHaveLength(20);
    expect(p.evaluated.filter((e) => e.selected)).toHaveLength(3);
  });

  it('ranks Option A highest on overall fit', () => {
    const p = gen({});
    const best = Math.max(...p.evaluated.map((e) => e.overall));
    expect(p.options[0]!.scores.overall).toBe(best);
  });

  it('respects a request for two options', () => {
    expect(gen({ preferences: { optionCount: 2 } }).options).toHaveLength(2);
  });

  it('offers a cheaper option B when one is competitive', () => {
    const p = gen({});
    const [a, b] = p.options;
    expect(b!.role).toBe('cost');
    expect(b!.cost.monthly).toBeLessThan(a!.cost.monthly);
  });

  it('excludes providers lacking a required attestation', () => {
    const p = gen({ compliance: { frameworks: ['fedramp'], dataResidency: 'us' } });
    expect(p.evaluated.some((e) => e.provider === 'DigitalOcean')).toBe(false);
    expect(p.rejected.find((r) => r.subject.startsWith('DigitalOcean'))?.reason).toMatch(/FedRAMP/);
  });

  it('excludes providers without regions in the required geography', () => {
    const p = gen({ compliance: { dataResidency: 'latam' } });
    expect(p.evaluated.some((e) => e.provider === 'DigitalOcean')).toBe(false);
    expect(p.rejected[0]!.reason).toMatch(/Latin America/);
  });

  it('honours excluded providers and patterns', () => {
    const p = gen({ preferences: { excludedProviders: ['aws', 'oci'], excludedPatterns: ['kubernetes'] } });
    expect(p.options.every((o) => o.provider.id !== 'aws' && o.provider.id !== 'oci')).toBe(true);
    expect(p.evaluated.some((e) => e.pattern === 'Managed Kubernetes')).toBe(false);
    expect(p.evaluated).toHaveLength(9);
  });

  it("recommends the team's home cloud when the team is expert in it", () => {
    const p = gen({
      team: { providerSkills: { aws: 0, gcp: 0, azure: 3, oci: 0, digitalocean: 0 } },
      preferences: { priorities: { teamFit: 5, cost: 2 } },
    });
    expect(p.options[0]!.provider.id).toBe('azure');
  });

  it('avoids designs with only limited compliance coverage when compliant alternatives exist', () => {
    const p = gen(example('eu-fintech'));
    for (const o of p.options) {
      expect(o.security.compliance.every((c) => c.status === 'full'), o.title).toBe(true);
    }
  });

  it('warns when every design exceeds the budget', () => {
    const p = gen({ budget: { monthlyUsd: 50 } });
    expect(p.options.length).toBeGreaterThan(0);
    expect(p.warnings.join(' ')).toMatch(/Every viable design exceeds/);
    expect(p.options[0]!.cons.join(' ')).toMatch(/Exceeds the monthly budget/);
  });

  it('returns no options and an explanation when nothing is viable', () => {
    const p = gen({ preferences: { excludedProviders: ['aws', 'gcp', 'azure', 'oci', 'digitalocean'] } });
    expect(p.options).toHaveLength(0);
    expect(p.warnings[0]).toMatch(/No provider and pattern combination/);
  });

  it('flags traffic assumptions that look inconsistent with the user base', () => {
    const p = gen({ scale: { monthlyActiveUsers: 1000, peakRps: 5000 } });
    expect(p.warnings.join(' ')).toMatch(/looks unusual/);
  });

  it('prices implementation fees only when a day rate is supplied', () => {
    expect(gen({}).options[0]!.effort.fees).toBeUndefined();
    const fees = gen({ consultant: { dailyRateUsd: 1000 } }).options[0]!.effort.fees!;
    expect(fees.expected).toBeGreaterThan(0);
    expect(fees.low).toBeLessThan(fees.expected);
    expect(fees.high).toBeGreaterThan(fees.expected);
  });

  it('is deterministic for the same input and clock', () => {
    expect(JSON.stringify(gen(example('healthcare-saas')))).toBe(JSON.stringify(gen(example('healthcare-saas'))));
  });

  it('throws a readable error for invalid input', () => {
    expect(() => gen({ budget: { monthlyUsd: -1 } })).toThrow(/budget\.monthlyUsd/);
  });

  it.each(EXAMPLE_NAMES)('produces a complete proposal for the %s example', (name) => {
    const p = gen(example(name));
    expect(p.options).toHaveLength(3);
    for (const o of p.options) {
      expect(o.components.length).toBeGreaterThan(5);
      expect(o.security.tradeoffs.length).toBeGreaterThan(0);
      expect(o.security.controls.length).toBeGreaterThan(0);
      expect(o.effort.phases.reduce((s, ph) => s + ph.weeks, 0)).toBeGreaterThan(0);
      expect(o.rationale.length).toBeGreaterThan(20);
    }
  });
});
