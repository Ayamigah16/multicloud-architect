import type { ProviderProfile } from './catalog/providers';
import type { PatternProfile } from './catalog/patterns';
import type { Requirements } from './requirements';
import type { Sizing } from './sizing';
import { COMPLIANCE_LABELS, TECH_SKILL_LABELS, type ComplianceFramework } from './types';

export interface EffortPhase {
  name: string;
  weeks: number;
  activities: string;
}

export interface EffortEstimate {
  personWeeks: number;
  low: number;
  high: number;
  /** Elapsed weeks assuming ~1.5 FTE of delivery capacity. */
  calendarWeeks: number;
  drivers: string[];
  phases: EffortPhase[];
  /** Only present when the consultant supplied a day rate. */
  fees?: { low: number; expected: number; high: number; dailyRate: number };
}

const COMPLIANCE_EFFORT: Record<ComplianceFramework, number> = {
  hipaa: 2,
  pci_dss: 3,
  soc2: 1.5,
  iso27001: 1.5,
  gdpr: 1,
  fedramp: 8,
};

const PHASES: { name: string; share: number; activities: string }[] = [
  { name: 'Discovery & detailed design', share: 0.15, activities: 'Workshops, architecture decision records, threat model, cost baseline' },
  { name: 'Cloud foundation', share: 0.25, activities: 'Accounts/projects, identity & SSO, networking, IaC pipelines, guardrails' },
  { name: 'Platform & workload build', share: 0.3, activities: 'Compute platform, data services, CI/CD, environment promotion' },
  { name: 'Security & compliance hardening', share: 0.15, activities: 'WAF, logging, alerting, policy-as-code, evidence collection' },
  { name: 'Testing, cut-over & handover', share: 0.15, activities: 'Load & DR tests, migration, runbooks, team enablement' },
];

const round1 = (n: number) => Math.round(n * 2) / 2;

export function estimateEffort(
  req: Requirements,
  provider: ProviderProfile,
  pattern: PatternProfile,
  sizing: Sizing,
): EffortEstimate {
  const drivers: string[] = [`${pattern.name} baseline (${pattern.baseEffortWeeks} wks)`];
  let weeks = pattern.baseEffortWeeks;

  const addOn = (w: number, why: string) => {
    weeks += w;
    drivers.push(`${why} (+${w} wks)`);
  };

  if (sizing.cache.enabled) addOn(0.5, 'Caching layer');
  if (sizing.queue.enabled) addOn(1, 'Asynchronous processing');
  if (sizing.cdn.enabled) addOn(0.5, 'CDN and edge configuration');
  if (sizing.waf.required) addOn(0.5, 'WAF tuning');
  if (sizing.multiRegion) addOn(3, 'Multi-region disaster recovery');
  for (const f of req.compliance.frameworks) addOn(COMPLIANCE_EFFORT[f], `${COMPLIANCE_LABELS[f]} controls & evidence`);
  if (req.team.providerSkills[provider.id] < 2) addOn(1.5, `${provider.shortName} team enablement`);
  if (req.team.techSkills[pattern.skill] < 2) addOn(1, `${TECH_SKILL_LABELS[pattern.skill]} upskilling`);
  if (req.team.techSkills.terraform < 2) addOn(0.5, 'IaC coaching');

  const personWeeks = round1(weeks);
  const low = round1(weeks * 0.8);
  const high = round1(weeks * 1.3);
  const phases = PHASES.map((ph) => ({ name: ph.name, weeks: round1(weeks * ph.share), activities: ph.activities }));

  const rate = req.consultant.dailyRateUsd;
  const fees =
    rate > 0
      ? { low: low * 5 * rate, expected: personWeeks * 5 * rate, high: high * 5 * rate, dailyRate: rate }
      : undefined;

  return {
    personWeeks,
    low,
    high,
    calendarWeeks: Math.max(3, Math.ceil(weeks / 1.5)),
    drivers,
    phases,
    ...(fees ? { fees } : {}),
  };
}
