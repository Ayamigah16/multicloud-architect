/**
 * Format-independent proposal prose. Both the HTML and Markdown renderers consume these so the
 * client receives identical wording regardless of output format.
 */
import type { ArchitectureOption, Proposal } from '../core/engine';
import { listJoin, num, pct, usd, usdRange } from '../core/format';
import { PROVIDERS } from '../core/catalog/providers';
import { PATTERNS } from '../core/catalog/patterns';
import {
  COMPLIANCE_LABELS,
  GEOGRAPHY_LABELS,
  OPS_LABELS,
  PRIORITY_KEYS,
  PRIORITY_LABELS,
  PROVIDER_IDS,
  SKILL_LABELS,
  TECH_SKILLS,
  TECH_SKILL_LABELS,
  TRAFFIC_LABELS,
  WORKLOAD_LABELS,
} from '../core/types';

export function preparedBy(p: Proposal): string {
  const c = p.requirements.consultant;
  return [c.name, c.company].filter(Boolean).join(', ') || 'Independent cloud consultant';
}

export function budgetUsage(o: ArchitectureOption): string {
  return o.budgetRatio <= 1 ? `${pct(o.budgetRatio)} of budget` : `${pct(o.budgetRatio - 1)} over budget`;
}

export function executiveSummary(p: Proposal): string[] {
  const r = p.requirements;
  const author = r.consultant.company || r.consultant.name || 'we';
  const paras: string[] = [];
  const constraints = [`a monthly infrastructure budget of ${usd(r.budget.monthlyUsd)}`];
  if (r.compliance.frameworks.length > 0) {
    constraints.push(`${listJoin(r.compliance.frameworks.map((f) => COMPLIANCE_LABELS[f]))} compliance`);
  }
  if (r.compliance.dataResidency !== 'any') constraints.push(`data residency in ${GEOGRAPHY_LABELS[r.compliance.dataResidency]}`);
  constraints.push(`a ${r.scale.availabilityTarget}% availability target`);

  const intro = `${r.project.client} asked ${author === 'we' ? 'us' : author} to recommend a cloud architecture for ${r.project.name}.`;
  paras.push(r.project.summary.trim() ? `${intro} ${r.project.summary.trim()}` : intro);

  const providers = [...new Set(p.evaluated.map((e) => e.provider))];
  const patterns = [...new Set(p.evaluated.map((e) => e.pattern.toLowerCase()))];
  paras.push(
    `We evaluated ${p.evaluated.length} candidate designs — ${listJoin(patterns)} on ${listJoin(providers)} — against ${listJoin(
      constraints,
    )}, and the current skills of a ${r.team.size}-person team. Each design was costed bottom-up, assessed for security and compliance fit, and scored against the client's stated priorities.`,
  );

  const [a, ...rest] = p.options;
  if (!a) {
    paras.push('No design satisfied every hard constraint. The constraints that eliminated each provider are listed in Appendix A.');
    return paras;
  }
  paras.push(
    `We recommend Option A — ${a.title}, estimated at ${usd(a.cost.monthly)} per month (planning range ${usdRange(
      a.cost.monthlyLow,
      a.cost.monthlyHigh,
    )}, ${budgetUsage(a)}). ${a.rationale}`,
  );
  if (rest.length > 0) {
    paras.push(
      `${rest
        .map((o) => `Option ${o.letter} (${o.title}, ${usd(o.cost.monthly)}/month) is the ${o.roleTitle.toLowerCase()} choice`)
        .join('; ')}. Together they give ${r.project.client} a real choice of provider and operating model rather than a single take-it-or-leave-it design.`,
    );
  }
  return paras;
}

export function requirementRows(p: Proposal): [string, string][] {
  const r = p.requirements;
  const providerSkills = PROVIDER_IDS.filter((id) => r.team.providerSkills[id] > 0)
    .map((id) => `${PROVIDERS[id].shortName} (${SKILL_LABELS[r.team.providerSkills[id]]})`)
    .join(', ');
  const techSkills = TECH_SKILLS.filter((s) => r.team.techSkills[s] > 0)
    .map((s) => `${TECH_SKILL_LABELS[s]} (${SKILL_LABELS[r.team.techSkills[s]]})`)
    .join(', ');
  const features = [r.features.cdn && 'CDN', r.features.cache && 'caching', r.features.asyncProcessing && 'background jobs']
    .filter(Boolean)
    .join(', ');
  const rows: [string, string][] = [
    ['Workload', WORKLOAD_LABELS[r.project.workloadType]],
    ['Users', `${r.scale.monthlyActiveUsers.toLocaleString('en-US')} monthly active users`],
    ['Peak load', `${num(r.scale.peakRps)} requests/second, ${TRAFFIC_LABELS[r.scale.trafficPattern].toLowerCase()} traffic`],
    ['Availability', `${r.scale.availabilityTarget}%${r.scale.multiRegion ? ', multi-region' : ''}`],
    ['Data', `${num(r.data.databaseGb)} GB relational, ${num(r.data.objectStorageGb)} GB object storage, ${num(r.data.monthlyEgressGb)} GB/month egress`],
    ['Platform features', features || 'None beyond core services'],
    [
      'Budget',
      `${usd(r.budget.monthlyUsd)}/month infrastructure${r.budget.implementationUsd > 0 ? `; ${usd(r.budget.implementationUsd)} implementation` : ''}`,
    ],
    ['Compliance', r.compliance.frameworks.length ? r.compliance.frameworks.map((f) => COMPLIANCE_LABELS[f]).join(', ') : 'None specified'],
    ['Data residency', GEOGRAPHY_LABELS[r.compliance.dataResidency]],
    ['Team', `${r.team.size} people; ${OPS_LABELS[r.team.opsCapacity].toLowerCase()}`],
    ['Cloud experience', providerSkills || 'No prior cloud experience'],
    ['Technical skills', techSkills || 'None recorded'],
    [
      'Priorities',
      [...PRIORITY_KEYS]
        .sort((x, y) => r.preferences.priorities[y] - r.preferences.priorities[x])
        .map((k) => `${PRIORITY_LABELS[k]} (${r.preferences.priorities[k]}/5)`)
        .join(', '),
    ],
  ];
  if (r.preferences.preferredProviders.length) {
    rows.push(['Preferred providers', r.preferences.preferredProviders.map((id) => PROVIDERS[id].shortName).join(', ')]);
  }
  if (r.preferences.excludedProviders.length || r.preferences.excludedPatterns.length) {
    rows.push([
      'Exclusions',
      [
        ...r.preferences.excludedProviders.map((id) => PROVIDERS[id].shortName),
        ...r.preferences.excludedPatterns.map((id) => PATTERNS[id].name),
      ].join(', '),
    ]);
  }
  return rows;
}

export function nextSteps(p: Proposal): string[] {
  const a = p.options[0];
  if (!a) return ['Revisit the hard constraints listed in Appendix A and regenerate the proposal.'];
  const fw = p.requirements.compliance.frameworks;
  const steps = [
    `Select a preferred option and confirm the assumptions in Appendix B (in particular peak load and data volumes).`,
    `Validate pricing for the selected option with the ${a.provider.shortName} pricing calculator and request any enterprise or startup programme discounts.`,
  ];
  if (fw.includes('hipaa')) steps.push(`Execute a Business Associate Agreement with the chosen provider before any PHI is onboarded.`);
  if (fw.includes('pci_dss')) steps.push('Engage the payment processor and QSA early to agree cardholder-data scope and tokenisation approach.');
  if (fw.includes('fedramp')) steps.push('Confirm every service in the design is within the provider’s FedRAMP authorisation boundary.');
  if (fw.includes('gdpr')) steps.push('Sign the provider Data Processing Agreement and record the chosen regions in the records of processing.');
  steps.push(
    `Schedule a discovery workshop to produce the detailed design and threat model (estimated ${a.effort.phases[0]?.weeks ?? 1} week${
      (a.effort.phases[0]?.weeks ?? 1) === 1 ? '' : 's'
    }).`,
  );
  steps.push('Agree the implementation plan, milestones and acceptance criteria, then begin the cloud foundation phase.');
  return steps;
}

export const DISCLAIMER =
  'Cost figures are planning estimates derived from published list prices and the stated assumptions; they are not quotes and do not bind any provider. Actual costs depend on real usage, region, negotiated discounts and provider price changes. Compliance statements describe provider attestations only — achieving compliance remains a shared responsibility that depends on how the solution is built and operated.';
