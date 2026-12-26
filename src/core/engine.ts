import { PATTERNS, type PatternProfile } from './catalog/patterns';
import { PRICING_AS_OF, PROVIDERS, type ProviderProfile } from './catalog/providers';
import { estimateCost, ESTIMATE_RANGE, type CostEstimate } from './cost';
import { estimateEffort, type EffortEstimate } from './effort';
import { listJoin, pct, usd } from './format';
import { requireValid, type Requirements } from './requirements';
import { OPS_CAPACITY_LEVEL, SCORE_LABELS, costScore, overallScore, scaleFitScore, speedScore, teamFitScore, topDrivers, type Scores } from './scoring';
import { assessSecurity, type SecurityAssessment } from './security';
import { estimatePeakRpsFromUsers, sizeWorkload, type Sizing } from './sizing';
import {
  COMPLIANCE_LABELS,
  GEOGRAPHY_LABELS,
  PATTERN_IDS,
  PROVIDER_IDS,
  SKILL_LABELS,
  TECH_SKILL_LABELS,
  TRAFFIC_LABELS,
  type PatternId,
  type ProviderId,
} from './types';

export const ENGINE_VERSION = '0.1.0';

export type OptionRole = 'recommended' | 'cost' | 'alternative' | 'portable' | 'simple';

export const ROLE_TITLES: Record<OptionRole, string> = {
  recommended: 'Best overall fit',
  cost: 'Cost-optimised',
  alternative: 'Strong alternative',
  portable: 'Maximum portability',
  simple: 'Lowest operational overhead',
};

export type ComponentKind =
  | 'cdn'
  | 'waf'
  | 'ingress'
  | 'control_plane'
  | 'compute'
  | 'database'
  | 'cache'
  | 'object_storage'
  | 'queue'
  | 'identity'
  | 'secrets'
  | 'posture'
  | 'nat'
  | 'logging'
  | 'iac'
  | 'dr';

export interface ArchitectureComponent {
  /** Stable identifier for the component's role; diagrams key icons, layout and costs off it. */
  kind: ComponentKind;
  layer: 'Edge' | 'Ingress' | 'Compute' | 'Data' | 'Security' | 'Operations' | 'Resilience';
  service: string;
  purpose: string;
  thirdParty: boolean;
}

export interface Candidate {
  provider: ProviderProfile;
  pattern: PatternProfile;
  sizing: Sizing;
  cost: CostEstimate;
  security: SecurityAssessment;
  scores: Scores;
}

export interface ArchitectureOption {
  letter: string;
  role: OptionRole;
  roleTitle: string;
  title: string;
  rationale: string;
  provider: { id: ProviderId; name: string; shortName: string; color: string };
  pattern: { id: PatternId; name: string; summary: string };
  components: ArchitectureComponent[];
  sizing: Sizing;
  cost: CostEstimate;
  budgetRatio: number;
  scores: Scores;
  security: SecurityAssessment;
  operations: { lockIn: PatternProfile['lockIn']; opsBurden: string; skillGaps: string[] };
  effort: EffortEstimate;
  pros: string[];
  cons: string[];
}

export interface RejectedCandidate {
  subject: string;
  reason: string;
}

export interface EvaluatedCandidate {
  provider: string;
  pattern: string;
  monthly: number;
  overall: number;
  selected: boolean;
}

export interface Proposal {
  id: string;
  generatedAt: string;
  engineVersion: string;
  pricingAsOf: string;
  requirements: Requirements;
  options: ArchitectureOption[];
  evaluated: EvaluatedCandidate[];
  rejected: RejectedCandidate[];
  warnings: string[];
  assumptions: string[];
}

export interface GenerateOptions {
  now?: Date;
}

const LETTERS = ['A', 'B', 'C'];
/** Options picked for a secondary role must score within this many points of the best overall. */
const ROLE_SCORE_TOLERANCE = 15;

export function generateProposal(input: unknown, opts: GenerateOptions = {}): Proposal {
  const req = requireValid(input);
  const now = opts.now ?? new Date();
  const warnings: string[] = [];
  const rejected = findRejections(req);
  const rejectedProviders = new Set(rejected.providers);
  const rejectedPatterns = new Set(rejected.patterns);

  // Pass 1: size, price and assess every viable provider × pattern combination.
  const drafts = PROVIDER_IDS.filter((p) => !rejectedProviders.has(p)).flatMap((providerId) =>
    PATTERN_IDS.filter((p) => !rejectedPatterns.has(p)).map((patternId) => {
      const provider = PROVIDERS[providerId];
      const pattern = PATTERNS[patternId];
      const sizing = sizeWorkload(req, patternId);
      return {
        provider,
        pattern,
        sizing,
        cost: estimateCost(provider, patternId, sizing),
        security: assessSecurity(req, provider, pattern, sizing),
      };
    }),
  );

  // Pass 2: scores that depend on the whole candidate set (relative cost).
  const monthlies = drafts.map((d) => d.cost.monthly);
  const cheapest = Math.min(...monthlies);
  const priciest = Math.max(...monthlies);
  const candidates: Candidate[] = drafts.map((d) => {
    const parts = {
      cost: costScore(d.cost.monthly, req.budget.monthlyUsd, cheapest, priciest),
      security: d.security.score,
      teamFit: teamFitScore(req, d.provider, d.pattern),
      portability: d.pattern.portability,
      speed: speedScore(req, d.provider, d.pattern),
      scaleFit: scaleFitScore(req, d.provider, d.pattern),
    };
    const limitedCount = d.security.compliance.filter((c) => c.status === 'limited').length;
    return { ...d, scores: { ...parts, overall: overallScore(req, d.provider, parts, limitedCount) } };
  });

  const picks = selectOptions(req, candidates);
  const options = picks.map(({ candidate, role }, i) => buildOption(req, candidate, role, i, picks[0]!.candidate, cheapest));

  warnings.push(...collectWarnings(req, candidates, options));

  const selectedKeys = new Set(picks.map((p) => key(p.candidate)));
  const evaluated = [...candidates]
    .sort((a, b) => b.scores.overall - a.scores.overall || a.cost.monthly - b.cost.monthly)
    .map((c) => ({
      provider: c.provider.shortName,
      pattern: c.pattern.name,
      monthly: c.cost.monthly,
      overall: c.scores.overall,
      selected: selectedKeys.has(key(c)),
    }));

  return {
    id: `PRP-${now.toISOString().slice(0, 10).replaceAll('-', '')}-${slug(req.project.client).slice(0, 12).toUpperCase()}`,
    generatedAt: now.toISOString(),
    engineVersion: ENGINE_VERSION,
    pricingAsOf: PRICING_AS_OF,
    requirements: req,
    options,
    evaluated,
    rejected: rejected.entries,
    warnings,
    assumptions: buildAssumptions(req),
  };
}

// ---------------------------------------------------------------------------------------------
// Hard constraints
// ---------------------------------------------------------------------------------------------

function findRejections(req: Requirements) {
  const entries: RejectedCandidate[] = [];
  const providers: ProviderId[] = [];
  const patterns: PatternId[] = [];

  for (const id of PROVIDER_IDS) {
    const provider = PROVIDERS[id];
    const reasons: string[] = [];
    if (req.preferences.excludedProviders.includes(id)) reasons.push('excluded by client preference');
    const geo = req.compliance.dataResidency;
    if (geo !== 'any' && !provider.geographies.includes(geo)) {
      reasons.push(`no regions in ${GEOGRAPHY_LABELS[geo]} (data-residency requirement)`);
    }
    for (const f of req.compliance.frameworks) {
      if (provider.compliance[f].status === 'none') reasons.push(`${COMPLIANCE_LABELS[f]}: ${provider.compliance[f].note}`);
    }
    if (reasons.length > 0) {
      providers.push(id);
      entries.push({ subject: `${provider.name} (all patterns)`, reason: capitalise(listJoin(reasons)) });
    }
  }
  for (const id of PATTERN_IDS) {
    if (req.preferences.excludedPatterns.includes(id)) {
      patterns.push(id);
      entries.push({ subject: `${PATTERNS[id].name} (all providers)`, reason: 'Excluded by client preference' });
    }
  }
  return { entries, providers, patterns };
}

// ---------------------------------------------------------------------------------------------
// Option selection: a recommended design plus contrasting alternatives
// ---------------------------------------------------------------------------------------------

const key = (c: Candidate) => `${c.provider.id}:${c.pattern.id}`;

function selectOptions(req: Requirements, candidates: Candidate[]): { candidate: Candidate; role: OptionRole }[] {
  if (candidates.length === 0) return [];
  const byOverall = [...candidates].sort(
    (a, b) => b.scores.overall - a.scores.overall || a.cost.monthly - b.cost.monthly,
  );
  const best = byOverall[0]!;
  const picks: { candidate: Candidate; role: OptionRole }[] = [{ candidate: best, role: 'recommended' }];

  const fullyCompliant = (c: Candidate) => c.security.compliance.every((f) => f.status === 'full');

  /**
   * Picks the first suitable candidate from `ordered`. Candidates must be within the score
   * tolerance of the best design; designs with only limited coverage of a required framework are
   * used only when no fully covered design qualifies. Among those, prefer something that adds
   * diversity (a new operating model and/or provider) to what has already been picked.
   */
  const pickFrom = (ordered: Candidate[], prefer: 'provider' | 'pattern'): Candidate | undefined => {
    const taken = new Set(picks.map((p) => key(p.candidate)));
    const usedProviders = new Set(picks.map((p) => p.candidate.provider.id));
    const usedPatterns = new Set(picks.map((p) => p.candidate.pattern.id));
    const competitive = ordered.filter(
      (c) => !taken.has(key(c)) && c.scores.overall >= best.scores.overall - ROLE_SCORE_TOLERANCE,
    );
    const pool = competitive.some(fullyCompliant) ? competitive.filter(fullyCompliant) : competitive;
    const newProvider = (c: Candidate) => !usedProviders.has(c.provider.id);
    const newPattern = (c: Candidate) => !usedPatterns.has(c.pattern.id);
    return prefer === 'pattern'
      ? (pool.find(newPattern) ?? pool.find(newProvider) ?? pool[0])
      : (pool.find(newProvider) ?? pool[0]);
  };

  const byCost = [...candidates].sort((a, b) => a.cost.monthly - b.cost.monthly || b.scores.overall - a.scores.overall);
  const cheapestCompetitive = pickFrom(byCost, 'provider');
  if (cheapestCompetitive && cheapestCompetitive.cost.monthly < best.cost.monthly) {
    picks.push({ candidate: cheapestCompetitive, role: 'cost' });
  } else {
    const alt = pickFrom(byOverall, 'provider');
    if (alt) picks.push({ candidate: alt, role: 'alternative' });
  }

  if (req.preferences.optionCount === 3) {
    const wantPortable = req.preferences.priorities.portability >= 3 || req.team.techSkills.kubernetes >= 2;
    const embodies: Record<'portable' | 'simple', (c: Candidate) => boolean> = {
      portable: (c) => c.pattern.lockIn === 'Low',
      simple: (c) => c.pattern.opsBurden <= 1.5,
    };
    const roles: ('portable' | 'simple')[] = wantPortable ? ['portable', 'simple'] : ['simple'];
    let third: { candidate: Candidate; role: OptionRole } | undefined;
    for (const role of roles) {
      // Skip a role an earlier option already fulfils — it would not add a distinct trade-off.
      if (picks.some((p) => embodies[role](p.candidate))) continue;
      const candidate = pickFrom(byOverall.filter(embodies[role]), 'provider');
      if (candidate) {
        third = { candidate, role };
        break;
      }
    }
    if (!third) {
      const candidate = pickFrom(byOverall, 'pattern');
      if (candidate) third = { candidate, role: 'alternative' };
    }
    if (third) picks.push(third);
  }
  return picks;
}

// ---------------------------------------------------------------------------------------------
// Narrative
// ---------------------------------------------------------------------------------------------

function buildOption(
  req: Requirements,
  c: Candidate,
  role: OptionRole,
  index: number,
  best: Candidate,
  cheapest: number,
): ArchitectureOption {
  const letter = LETTERS[index]!;
  const budgetRatio = c.cost.monthly / req.budget.monthlyUsd;
  const effort = estimateEffort(req, c.provider, c.pattern, c.sizing);
  return {
    letter,
    role,
    roleTitle: ROLE_TITLES[role],
    title: `${c.provider.shortName} ${c.pattern.name}`,
    rationale: rationale(req, c, role, best, cheapest),
    provider: { id: c.provider.id, name: c.provider.name, shortName: c.provider.shortName, color: c.provider.color },
    pattern: { id: c.pattern.id, name: c.pattern.name, summary: c.pattern.summary },
    components: components(c),
    sizing: c.sizing,
    cost: c.cost,
    budgetRatio,
    scores: c.scores,
    security: c.security,
    operations: {
      lockIn: c.pattern.lockIn,
      opsBurden: c.pattern.opsBurden <= 1.5 ? 'Low' : c.pattern.opsBurden <= 3 ? 'Moderate' : 'High',
      skillGaps: skillGaps(req, c),
    },
    effort,
    pros: pros(req, c, budgetRatio, cheapest),
    cons: cons(req, c, budgetRatio),
  };
}

function rationale(req: Requirements, c: Candidate, role: OptionRole, best: Candidate, cheapest: number): string {
  const drivers = topDrivers(req, c.scores).map((d) => SCORE_LABELS[d].toLowerCase());
  switch (role) {
    case 'recommended': {
      const alsoCheapest = c.cost.monthly === cheapest ? ' It is also the lowest-cost viable design.' : '';
      return `Highest weighted fit (${c.scores.overall}/100) against the stated priorities, led by ${listJoin(drivers)}.${alsoCheapest}`;
    }
    case 'cost': {
      const saving = 1 - c.cost.monthly / best.cost.monthly;
      return `Lowest estimated run cost among the competitive designs at ${usd(c.cost.monthly)}/month${
        saving > 0.01 ? ` — ${pct(saving)} below Option A` : ''
      }, while still scoring ${c.scores.overall}/100 overall.`;
    }
    case 'alternative':
      return c.provider.id === best.provider.id
        ? `A different operating model on ${c.provider.shortName} (${lowerFirst(c.pattern.name)}, ${c.scores.overall}/100), for a client who wants to stay with one provider but weigh a different set of trade-offs.`
        : c.pattern.id === best.pattern.id
          ? `The best-scoring design on a different provider (${c.scores.overall}/100), giving the client genuine vendor choice at a comparable fit.`
          : `A contrasting design — ${lowerFirst(c.pattern.name)} on ${c.provider.shortName} (${c.scores.overall}/100) — that offers both a different provider and a different operating model.`;
    case 'portable':
      return `Built on ${lowerFirst(c.pattern.name)} for the lowest lock-in: workloads, pipelines and security tooling move between clouds with minimal rework.`;
    case 'simple':
      return `Minimises day-2 operations — ${c.provider.shortName} runs the platform, so the team can focus on the product rather than infrastructure.`;
  }
}

function components(c: Candidate): ArchitectureComponent[] {
  const s = c.provider.services;
  const tp = c.provider.thirdParty;
  const list: ArchitectureComponent[] = [];
  const add = (
    kind: ComponentKind,
    layer: ArchitectureComponent['layer'],
    service: string,
    purpose: string,
    thirdParty = false,
  ) => list.push({ kind, layer, service, purpose, thirdParty });

  if (c.sizing.cdn.enabled) add('cdn', 'Edge', s.cdn, 'Caches static assets and media close to users', tp.cdn === true);
  if (c.sizing.waf.required) {
    add('waf', 'Edge', s.waf, 'Blocks OWASP Top 10 attacks, bots and abusive traffic', tp.waf === true);
  }
  add('ingress', 'Ingress', s.ingress[c.pattern.id], 'TLS termination and routing to application services');
  if (c.pattern.id === 'kubernetes') add('control_plane', 'Compute', s.controlPlane, 'Managed Kubernetes API and scheduling');
  add('compute', 'Compute', s.compute[c.pattern.id], 'Runs the application tier with autoscaling');
  add('database', 'Data', s.database, `Primary relational database (${c.sizing.db.label}${c.sizing.db.ha ? ', HA' : ''})`);
  if (c.sizing.cache.enabled) add('cache', 'Data', s.cache, 'Session store and hot-path caching');
  add('object_storage', 'Data', s.objectStorage, 'Documents, media, backups and static assets');
  if (c.sizing.queue.enabled) {
    add('queue', 'Data', s.queue, 'Decouples background jobs from user requests', tp.queue === true);
  }
  add('identity', 'Security', s.identity, 'Single sign-on, MFA and least-privilege access');
  add('secrets', 'Security', s.secrets, 'Secrets storage and encryption key management', tp.secrets === true);
  add('posture', 'Security', s.posture, 'Threat detection and misconfiguration alerts', tp.posture === true);
  if (c.sizing.nat.required) {
    add('nat', 'Security', s.nat, 'Controlled outbound access from private subnets', tp.nat === true);
  }
  add('logging', 'Operations', s.logging, 'Metrics, logs, dashboards and alerting', tp.logging === true);
  add('iac', 'Operations', s.iac, 'Reproducible, reviewable infrastructure changes');
  if (c.sizing.multiRegion) {
    add('dr', 'Resilience', 'Warm-standby secondary region', 'Regional disaster recovery with replicated data');
  }
  return list;
}

function skillGaps(req: Requirements, c: Candidate): string[] {
  const gaps: string[] = [];
  const providerSkill = req.team.providerSkills[c.provider.id];
  if (providerSkill < 2) gaps.push(`${c.provider.shortName} (team level: ${SKILL_LABELS[providerSkill]})`);
  const skill = req.team.techSkills[c.pattern.skill];
  if (skill < 2) gaps.push(`${TECH_SKILL_LABELS[c.pattern.skill]} (team level: ${SKILL_LABELS[skill]})`);
  if (req.team.techSkills.terraform < 2) gaps.push(`Infrastructure as Code (team level: ${SKILL_LABELS[req.team.techSkills.terraform]})`);
  return gaps;
}

function pros(req: Requirements, c: Candidate, budgetRatio: number, cheapest: number): string[] {
  const out: string[] = [];
  if (budgetRatio <= 0.85) {
    out.push(`Fits the budget with ${pct(1 - budgetRatio)} headroom (${usd(c.cost.monthly)} vs ${usd(req.budget.monthlyUsd)}/month).`);
  } else if (budgetRatio <= 1) {
    out.push(`Within the ${usd(req.budget.monthlyUsd)}/month budget.`);
  }
  if (c.cost.monthly === cheapest) out.push('Lowest estimated monthly cost of all designs evaluated.');
  const providerSkill = req.team.providerSkills[c.provider.id];
  if (providerSkill >= 2) out.push(`Team is already ${SKILL_LABELS[providerSkill].toLowerCase()} on ${c.provider.shortName}.`);
  const patternSkill = req.team.techSkills[c.pattern.skill];
  if (patternSkill >= 2) out.push(`Builds on the team's existing ${TECH_SKILL_LABELS[c.pattern.skill]} skills.`);
  const fw = c.security.compliance;
  if (fw.length > 0 && fw.every((f) => f.status === 'full')) {
    out.push(`Full provider coverage for ${listJoin(fw.map((f) => f.label))}.`);
  }
  if (c.pattern.lockIn === 'Low') out.push('Low vendor lock-in — standard, portable building blocks.');
  if (c.pattern.opsBurden <= 1.5) out.push('Minimal operational overhead — no servers or clusters to manage.');
  if (c.cost.commitmentSavingsMonthly > 0) {
    out.push(`A 1-year commitment saves ~${usd(c.cost.commitmentSavingsMonthly)}/month (${c.cost.commitmentName}).`);
  }
  if (c.provider.pricing.egressFreeGb >= 1000 && req.data.monthlyEgressGb >= 1000) {
    out.push(`Generous free data egress (${(c.provider.pricing.egressFreeGb / 1024).toFixed(0)} TB/month) keeps transfer costs low.`);
  }
  return out;
}

function cons(req: Requirements, c: Candidate, budgetRatio: number): string[] {
  const out: string[] = [];
  if (budgetRatio > 1) out.push(`Exceeds the monthly budget by ${pct(budgetRatio - 1)}.`);
  const providerSkill = req.team.providerSkills[c.provider.id];
  if (providerSkill <= 1) {
    out.push(
      `Team has ${providerSkill === 0 ? 'no' : 'only basic'} ${c.provider.shortName} experience — plan for enablement.`,
    );
  }
  if (req.team.techSkills[c.pattern.skill] <= 1) out.push(`Limited ${TECH_SKILL_LABELS[c.pattern.skill]} experience in the team.`);
  if (c.pattern.opsBurden > OPS_CAPACITY_LEVEL[req.team.opsCapacity]) {
    out.push('Ongoing operational effort exceeds the team’s current operations capacity.');
  }
  if (c.pattern.lockIn === 'High') out.push('High lock-in: function code, triggers and IAM wiring are provider-specific.');
  const limited = c.security.compliance.filter((f) => f.status === 'limited');
  if (limited.length > 0) out.push(`Limited provider coverage for ${listJoin(limited.map((f) => f.label))} — verify scope.`);
  const thirdParty = c.cost.lines.filter((l) => l.thirdParty).map((l) => l.service.replace(/ \(.*\)$/, ''));
  if (thirdParty.length > 0) out.push(`Relies on third-party services: ${listJoin(thirdParty)}.`);
  if (!c.provider.multiAz && req.scale.availabilityTarget >= 99.95) {
    out.push(`Regions lack availability zones — ${req.scale.availabilityTarget}% availability needs multi-region failover.`);
  }
  if (c.pattern.id === 'serverless' && req.scale.trafficPattern === 'steady' && req.scale.peakRps >= 500) {
    out.push('Per-request pricing is less efficient for sustained high throughput.');
  }
  if (c.pattern.id === 'kubernetes' && req.scale.peakRps < 50) out.push('Kubernetes is heavyweight for the current scale.');
  return out;
}

function collectWarnings(req: Requirements, candidates: Candidate[], options: ArchitectureOption[]): string[] {
  const out: string[] = [];
  if (candidates.length === 0) {
    out.push(
      'No provider and pattern combination satisfies every hard constraint. Relax the excluded providers/patterns, data-residency or compliance requirements.',
    );
    return out;
  }
  const lowest = Math.min(...candidates.map((c) => c.cost.monthly));
  if (lowest > req.budget.monthlyUsd) {
    out.push(
      `Every viable design exceeds the ${usd(req.budget.monthlyUsd)}/month budget; the lowest is ${usd(lowest)}/month (${pct(
        lowest / req.budget.monthlyUsd - 1,
      )} over). Consider revisiting the availability target, scale assumptions or budget.`,
    );
  }
  if (options.length < req.preferences.optionCount) {
    out.push(`Only ${options.length} distinct option(s) satisfy the constraints (requested ${req.preferences.optionCount}).`);
  }
  if (req.compliance.frameworks.includes('fedramp') && !['any', 'us'].includes(req.compliance.dataResidency)) {
    out.push(
      `FedRAMP workloads must run in US government regions, which conflicts with the ${GEOGRAPHY_LABELS[req.compliance.dataResidency]} residency requirement.`,
    );
  }
  if (req.scale.monthlyActiveUsers > 0) {
    const expected = estimatePeakRpsFromUsers(req.scale.monthlyActiveUsers, req.scale.trafficPattern);
    if (req.scale.peakRps > expected * 10 || req.scale.peakRps * 10 < expected) {
      out.push(
        `Peak load of ${req.scale.peakRps} req/s looks unusual for ${req.scale.monthlyActiveUsers.toLocaleString('en-US')} monthly users (typical: ~${expected} req/s). Validate traffic assumptions before sharing.`,
      );
    }
  }
  const optionWarnings = options.flatMap((o) =>
    o.security.compliance
      .filter((f) => f.status === 'limited')
      .map((f) => `Option ${o.letter} (${o.provider.shortName}) has limited ${f.label} coverage: ${f.note}`),
  );
  out.push(...optionWarnings);
  return out;
}

function buildAssumptions(req: Requirements): string[] {
  return [
    `Prices are indicative on-demand list prices in USD for a reference region (US East or nearest equivalent), compiled ${PRICING_AS_OF}. They exclude taxes, marketplace software, negotiated enterprise discounts and free-tier credits unless stated.`,
    `Estimates are presented as a planning range of −${pct(1 - ESTIMATE_RANGE.low)} / +${pct(ESTIMATE_RANGE.high - 1)}; validate with each provider's pricing calculator before contractual commitment.`,
    `Capacity is sized for a peak of ${req.scale.peakRps.toLocaleString('en-US')} requests/second with 30% headroom, a ${TRAFFIC_LABELS[req.scale.trafficPattern].toLowerCase()} traffic profile, and a 730-hour month.`,
    'Availability targets of 99.9% or higher use a standby database in a second zone and at least two application instances; 99.99% or an explicit multi-region requirement adds a warm-standby secondary region.',
    'Managed Kubernetes options use the production (SLA-backed) control-plane tier on every provider.',
    'Regulated workloads (HIPAA, PCI DSS, FedRAMP) include a WAF, private networking with controlled egress, customer-managed keys and extended audit-log retention.',
    'Committed-use pricing assumes 1-year, no-upfront commitments on eligible compute, database and cache resources.',
    'Implementation effort assumes an experienced cloud consultant working alongside the client team, with roughly 1.5 FTE of combined delivery capacity.',
    'Application refactoring, data migration volumes and third-party licence costs are out of scope unless listed.',
  ];
}

function lowerFirst(s: string): string {
  return s.charAt(0).toLowerCase() + s.slice(1);
}

function capitalise(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'client';
}
