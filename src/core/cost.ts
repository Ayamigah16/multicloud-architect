import type { ProviderProfile, ThirdPartyComponent } from './catalog/providers';
import type { Sizing } from './sizing';
import type { ComponentId, PatternId } from './types';

export interface CostLine {
  id: ComponentId;
  category: string;
  service: string;
  detail: string;
  monthly: number;
  /** Covered by the provider's 1-year commitment programme. */
  commitEligible: boolean;
  thirdParty: boolean;
}

export interface CostEstimate {
  lines: CostLine[];
  monthly: number;
  /** Planning range: estimates are indicative, so present a band rather than a single number. */
  monthlyLow: number;
  monthlyHigh: number;
  annual: number;
  committedMonthly: number;
  commitmentSavingsMonthly: number;
  commitmentName: string;
  supportPlan: string;
}

export const ESTIMATE_RANGE = { low: 0.85, high: 1.25 } as const;

const money = (n: number) => Math.round(n * 100) / 100;
const fmt = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 1 });

export function estimateCost(provider: ProviderProfile, pattern: PatternId, sizing: Sizing): CostEstimate {
  const p = provider.pricing;
  const s = provider.services;
  const c = sizing.compute;
  const lines: CostLine[] = [];

  const add = (
    id: ComponentId,
    category: string,
    service: string,
    detail: string,
    monthly: number,
    opts: { commit?: boolean; thirdParty?: ThirdPartyComponent } = {},
  ) => {
    lines.push({
      id,
      category,
      service,
      detail,
      monthly: money(Math.max(0, monthly)),
      commitEligible: opts.commit ?? false,
      thirdParty: opts.thirdParty ? provider.thirdParty[opts.thirdParty] === true : false,
    });
  };

  // --- Compute -----------------------------------------------------------------------------
  const nodeMonthly = p.computeNodeMonthly * (1 - p.automaticComputeDiscount);
  const sudNote = p.automaticComputeDiscount > 0 ? ` (incl. ${p.automaticComputeDiscount * 100}% sustained-use discount)` : '';
  switch (pattern) {
    case 'vm':
      add('compute', 'Compute', s.compute.vm, c.detail + sudNote, c.nodes * nodeMonthly, { commit: true });
      break;
    case 'kubernetes':
      add('control_plane', 'Compute', s.controlPlane, '1 production cluster with uptime SLA', p.k8sControlPlaneMonthly);
      add('compute', 'Compute', s.compute.kubernetes, c.detail + sudNote, c.nodes * nodeMonthly, { commit: true });
      break;
    case 'container_paas':
      add(
        'compute',
        'Compute',
        s.compute.container_paas,
        c.detail,
        c.vcpuHours * p.containerVcpuHour + c.gbHours * p.containerGbHour,
        { commit: true },
      );
      break;
    case 'serverless':
      add(
        'compute',
        'Compute',
        s.compute.serverless,
        c.detail,
        sizing.requestsMillions * p.functionPerMillionRequests + c.gbSeconds * p.functionPerGbSecond,
      );
      break;
  }

  // --- Ingress -----------------------------------------------------------------------------
  const lbMonthly = p.loadBalancerMonthly + p.loadBalancerPerGb * sizing.originEgressGb;
  if (pattern === 'serverless') {
    add(
      'ingress',
      'Networking',
      s.ingress.serverless,
      `${fmt(sizing.requestsMillions)}M API requests/month`,
      sizing.requestsMillions * p.apiGatewayPerMillion,
    );
  } else if (pattern === 'container_paas') {
    const forcing = provider.paasIngress.lbRequiredFor.filter(
      (f) => (f === 'waf' && sizing.waf.required) || (f === 'cdn' && sizing.cdn.enabled),
    );
    const needsLb = !provider.paasIngress.included || forcing.length > 0;
    add(
      'ingress',
      'Networking',
      s.ingress.container_paas,
      needsLb
        ? forcing.length > 0
          ? `Load balancer required for ${forcing.map((f) => f.toUpperCase()).join(' + ')} integration`
          : 'Regional L7 load balancer'
        : 'Included with the platform',
      needsLb ? lbMonthly : 0,
    );
  } else {
    add('ingress', 'Networking', s.ingress[pattern], 'Regional L7 load balancer with managed TLS', lbMonthly);
  }

  // --- Data --------------------------------------------------------------------------------
  const dbFactor = sizing.db.ha ? 2 : 1;
  add(
    'database',
    'Data',
    s.database,
    `${sizing.db.label}, ${sizing.db.ha ? 'high-availability standby in a second zone' : 'single zone'}, ${fmt(sizing.db.storageGb)} GB storage`,
    (p.dbSmallMonthly * sizing.db.multiplier + p.dbStoragePerGb * sizing.db.storageGb) * dbFactor,
    { commit: true },
  );
  if (sizing.cache.enabled) {
    add(
      'cache',
      'Data',
      s.cache,
      `~${6 * sizing.cache.multiplier} GB${sizing.cache.ha ? ', primary + replica' : ', single node'}`,
      p.cacheSmallMonthly * sizing.cache.multiplier * (sizing.cache.ha ? 2 : 1),
      { commit: true },
    );
  }
  const storageGb = sizing.objectStorageGb;
  add(
    'object_storage',
    'Data',
    s.objectStorage,
    `${fmt(storageGb)} GB standard tier`,
    p.objectStorageBaseMonthly + Math.max(0, storageGb - p.objectStorageFreeGb) * p.objectStoragePerGb,
  );
  if (sizing.queue.enabled) {
    add(
      'queue',
      'Data',
      s.queue,
      `~${fmt(sizing.queue.millions)}M messages/month`,
      p.queueBaseMonthly + sizing.queue.millions * p.queuePerMillion,
      { thirdParty: 'queue' },
    );
  }
  add(
    'backup',
    'Data',
    'Automated backups',
    `Point-in-time recovery, ~${fmt(sizing.db.storageGb)} GB of retained snapshots`,
    sizing.db.storageGb * p.backupPerGb,
  );

  // --- Edge & network ----------------------------------------------------------------------
  if (sizing.cdn.enabled) {
    add(
      'cdn',
      'Networking',
      s.cdn,
      `${fmt(sizing.cdn.gb)} GB/month served from edge (~70% of egress)`,
      p.cdnBaseMonthly + Math.max(0, sizing.cdn.gb - p.cdnFreeGb) * p.cdnPerGb,
      { thirdParty: 'cdn' },
    );
  }
  add(
    'egress',
    'Networking',
    'Internet data transfer',
    `${fmt(sizing.originEgressGb)} GB/month from origin`,
    Math.max(0, sizing.originEgressGb - p.egressFreeGb) * p.egressPerGb,
  );
  if (sizing.nat.required) {
    add(
      'nat',
      'Networking',
      s.nat,
      `Private subnets with controlled outbound access (~${fmt(sizing.nat.gb)} GB processed)`,
      p.natMonthly + sizing.nat.gb * p.natPerGb,
      { thirdParty: 'nat' },
    );
  }

  // --- Security & operations ---------------------------------------------------------------
  if (sizing.waf.required) {
    add(
      'waf',
      'Security',
      s.waf,
      `OWASP managed rules + rate limiting (${sizing.waf.reasons.join('; ')})`,
      p.wafBaseMonthly + sizing.requestsMillions * p.wafPerMillion,
      { thirdParty: 'waf' },
    );
  }
  add('secrets', 'Security', s.secrets, sizing.regulated ? 'Customer-managed keys, ~20 secrets' : '~20 secrets, 2 keys', p.secretsMonthly, {
    thirdParty: 'secrets',
  });
  add(
    'posture',
    'Security',
    s.posture,
    `Threat detection and posture management (${c.postureNodes} host-equivalent${c.postureNodes === 1 ? '' : 's'})`,
    p.postureBaseMonthly + p.posturePerNodeMonthly * c.postureNodes,
    { thirdParty: 'posture' },
  );
  add(
    'logging',
    'Operations',
    s.logging,
    `~${fmt(sizing.logsGb)} GB/month ingested${sizing.regulated ? ', extended audit retention' : ''}`,
    Math.max(0, sizing.logsGb - p.logsFreeGb) * p.logsPerGb,
    { thirdParty: 'logging' },
  );

  // --- Resilience --------------------------------------------------------------------------
  if (sizing.multiRegion) {
    const primaryTier = lines
      .filter((l) => ['compute', 'control_plane', 'database', 'cache'].includes(l.id))
      .reduce((sum, l) => sum + l.monthly, 0);
    const replication = storageGb * p.objectStoragePerGb;
    add(
      'dr',
      'Resilience',
      'Warm-standby secondary region',
      'Scaled-down replica of compute and data tiers (~50%) plus cross-region storage replication',
      primaryTier * 0.5 + replication,
      { commit: true },
    );
  }

  // --- Regulated region premium ------------------------------------------------------------
  if (sizing.fedramp && provider.regulatedRegionUplift > 0) {
    const usage = lines.reduce((sum, l) => sum + l.monthly, 0);
    add(
      'regulated_region',
      'Compliance',
      provider.regulatedRegionName,
      `≈${Math.round(provider.regulatedRegionUplift * 100)}% price premium for government-authorised regions`,
      usage * provider.regulatedRegionUplift,
    );
  }

  // --- Support -----------------------------------------------------------------------------
  const usage = lines.reduce((sum, l) => sum + l.monthly, 0);
  const tier = sizing.premiumSupport ? provider.support.premium : provider.support.standard;
  add(
    'support',
    'Support',
    tier.name,
    tier.percent > 0
      ? `Greater of $${tier.minMonthly}/month or ${Math.round(tier.percent * 100)}% of usage`
      : tier.minMonthly > 0
        ? 'Flat monthly fee'
        : 'Included with account',
    Math.max(tier.minMonthly, usage * tier.percent),
  );

  const monthly = money(lines.reduce((sum, l) => sum + l.monthly, 0));
  const eligible = lines.filter((l) => l.commitEligible).reduce((sum, l) => sum + l.monthly, 0);
  const savings = money(eligible * provider.commitment.discount);

  return {
    lines,
    monthly,
    monthlyLow: money(monthly * ESTIMATE_RANGE.low),
    monthlyHigh: money(monthly * ESTIMATE_RANGE.high),
    annual: money(monthly * 12),
    committedMonthly: money(monthly - savings),
    commitmentSavingsMonthly: savings,
    commitmentName: provider.commitment.name,
    supportPlan: tier.name,
  };
}
