import { describe, expect, it } from 'vitest';
import { PROVIDERS } from '../src/core/catalog/providers';
import { estimateCost } from '../src/core/cost';
import { estimatePeakRpsFromUsers, sizeWorkload } from '../src/core/sizing';
import { PATTERN_IDS, PROVIDER_IDS } from '../src/core/types';
import { req } from './helpers';

describe('sizeWorkload', () => {
  it('runs at least two instances when availability is 99.9% or higher', () => {
    expect(sizeWorkload(req({ scale: { availabilityTarget: 99.9, peakRps: 5 } }), 'vm').compute.minNodes).toBe(2);
    expect(sizeWorkload(req({ scale: { availabilityTarget: 99.5, peakRps: 5 } }), 'vm').compute.minNodes).toBe(1);
  });

  it('scales node count with peak load', () => {
    const small = sizeWorkload(req({ scale: { peakRps: 100 } }), 'kubernetes').compute.nodes;
    const large = sizeWorkload(req({ scale: { peakRps: 2000 } }), 'kubernetes').compute.nodes;
    expect(large).toBeGreaterThan(small);
  });

  it('bills spiky traffic less than steady traffic on scale-to-zero platforms', () => {
    const steady = sizeWorkload(req({ scale: { trafficPattern: 'steady', peakRps: 500 } }), 'serverless');
    const spiky = sizeWorkload(req({ scale: { trafficPattern: 'spiky', peakRps: 500 } }), 'serverless');
    expect(spiky.compute.gbSeconds).toBeLessThan(steady.compute.gbSeconds);
  });

  it('escalates the database tier by load or by data volume', () => {
    expect(sizeWorkload(req({ scale: { peakRps: 100 }, data: { databaseGb: 50 } }), 'vm').db.multiplier).toBe(1);
    expect(sizeWorkload(req({ scale: { peakRps: 2000 }, data: { databaseGb: 50 } }), 'vm').db.multiplier).toBe(4);
    expect(sizeWorkload(req({ scale: { peakRps: 100 }, data: { databaseGb: 5000 } }), 'vm').db.multiplier).toBe(8);
  });

  it('forces a WAF and private networking for regulated frameworks', () => {
    const s = sizeWorkload(req({ compliance: { frameworks: ['pci_dss'] } }), 'serverless');
    expect(s.waf.required).toBe(true);
    expect(s.waf.reasons.join()).toContain('PCI DSS');
    expect(s.nat.required).toBe(true);
    expect(s.regulated).toBe(true);
  });

  it('does not force a WAF for SOC 2 alone', () => {
    expect(sizeWorkload(req({ compliance: { frameworks: ['soc2'] } }), 'container_paas').waf.required).toBe(false);
  });

  it('adds a secondary region at 99.99%', () => {
    expect(sizeWorkload(req({ scale: { availabilityTarget: 99.99 } }), 'vm').multiRegion).toBe(true);
  });
});

describe('estimateCost', () => {
  it('produces finite, non-negative line items that sum to the total for every provider and pattern', () => {
    const r = req({ compliance: { frameworks: ['hipaa'] }, features: { asyncProcessing: true }, scale: { availabilityTarget: 99.99 } });
    for (const providerId of PROVIDER_IDS) {
      for (const pattern of PATTERN_IDS) {
        const cost = estimateCost(PROVIDERS[providerId], pattern, sizeWorkload(r, pattern));
        for (const line of cost.lines) {
          expect(Number.isFinite(line.monthly), `${providerId}/${pattern}/${line.id}`).toBe(true);
          expect(line.monthly).toBeGreaterThanOrEqual(0);
        }
        const sum = cost.lines.reduce((s, l) => s + l.monthly, 0);
        expect(cost.monthly).toBeCloseTo(sum, 1);
        expect(cost.monthlyLow).toBeLessThan(cost.monthly);
        expect(cost.monthlyHigh).toBeGreaterThan(cost.monthly);
        expect(cost.committedMonthly).toBeLessThanOrEqual(cost.monthly);
      }
    }
  });

  it('includes a Kubernetes control plane only for the Kubernetes pattern', () => {
    const r = req();
    expect(estimateCost(PROVIDERS.aws, 'kubernetes', sizeWorkload(r, 'kubernetes')).lines.some((l) => l.id === 'control_plane')).toBe(true);
    expect(estimateCost(PROVIDERS.aws, 'vm', sizeWorkload(r, 'vm')).lines.some((l) => l.id === 'control_plane')).toBe(false);
  });

  it('applies the OCI free egress allowance', () => {
    const r = req({ data: { monthlyEgressGb: 5000 }, features: { cdn: false } });
    const egress = (p: 'oci' | 'aws') =>
      estimateCost(PROVIDERS[p], 'vm', sizeWorkload(r, 'vm')).lines.find((l) => l.id === 'egress')!.monthly;
    expect(egress('oci')).toBe(0);
    expect(egress('aws')).toBeGreaterThan(400);
  });

  it('adds a government-region premium for FedRAMP', () => {
    const r = req({ compliance: { frameworks: ['fedramp'] } });
    const cost = estimateCost(PROVIDERS.aws, 'vm', sizeWorkload(r, 'vm'));
    expect(cost.lines.find((l) => l.id === 'regulated_region')?.service).toBe('AWS GovCloud (US)');
  });

  it('only adds a load balancer to managed containers when the platform needs one', () => {
    const plain = req({ features: { cdn: false } });
    const withWaf = req({ features: { cdn: false }, compliance: { waf: true } });
    const ingress = (r: ReturnType<typeof req>, p: 'gcp' | 'aws') =>
      estimateCost(PROVIDERS[p], 'container_paas', sizeWorkload(r, 'container_paas')).lines.find((l) => l.id === 'ingress')!.monthly;
    expect(ingress(plain, 'gcp')).toBe(0);
    expect(ingress(withWaf, 'gcp')).toBeGreaterThan(0);
    expect(ingress(plain, 'aws')).toBeGreaterThan(0);
  });

  it('flags third-party services where the provider has no native equivalent', () => {
    const r = req({ compliance: { waf: true } });
    const cost = estimateCost(PROVIDERS.digitalocean, 'vm', sizeWorkload(r, 'vm'));
    expect(cost.lines.find((l) => l.id === 'waf')?.thirdParty).toBe(true);
    expect(estimateCost(PROVIDERS.aws, 'vm', sizeWorkload(r, 'vm')).lines.some((l) => l.thirdParty)).toBe(false);
  });

  it('chooses premium support for regulated or high-availability workloads', () => {
    const std = estimateCost(PROVIDERS.aws, 'vm', sizeWorkload(req(), 'vm'));
    const prem = estimateCost(PROVIDERS.aws, 'vm', sizeWorkload(req({ scale: { availabilityTarget: 99.95 } }), 'vm'));
    expect(std.supportPlan).toBe('AWS Developer Support');
    expect(prem.supportPlan).toBe('AWS Business Support');
  });
});

describe('estimatePeakRpsFromUsers', () => {
  it('grows with users and with burstier traffic', () => {
    expect(estimatePeakRpsFromUsers(100_000, 'business_hours')).toBeGreaterThan(estimatePeakRpsFromUsers(10_000, 'business_hours'));
    expect(estimatePeakRpsFromUsers(50_000, 'spiky')).toBeGreaterThan(estimatePeakRpsFromUsers(50_000, 'steady'));
    expect(estimatePeakRpsFromUsers(0, 'steady')).toBe(5);
  });
});
