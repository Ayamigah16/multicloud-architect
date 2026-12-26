import type { ProviderProfile } from './catalog/providers';
import type { PatternProfile } from './catalog/patterns';
import type { Requirements } from './requirements';
import { PRIORITY_KEYS, type OpsCapacity, type PriorityKey } from './types';

export interface Scores {
  cost: number;
  security: number;
  teamFit: number;
  portability: number;
  speed: number;
  /** How well the pattern suits the workload's scale and traffic shape. */
  scaleFit: number;
  overall: number;
}

export type ScoreDimension = Exclude<keyof Scores, 'overall'>;

export const SCORE_LABELS: Record<ScoreDimension, string> = {
  cost: 'Cost',
  security: 'Security & compliance',
  teamFit: 'Team fit',
  portability: 'Portability',
  speed: 'Speed to market',
  scaleFit: 'Scale fit',
};

const SKILL_POINTS = [15, 45, 75, 100] as const;
export const OPS_CAPACITY_LEVEL: Record<OpsCapacity, number> = { none: 1, part_time: 2.5, dedicated: 4.5 };
/** Scale fit is not user-weighted; it always counts with this weight. */
const SCALE_FIT_WEIGHT = 3;

const clamp = (n: number, lo = 0, hi = 100) => Math.min(hi, Math.max(lo, n));

/**
 * Blends absolute budget fit (70%) with cost relative to the other viable candidates (30%), so that
 * two in-budget options are still distinguished by price.
 */
export function costScore(monthly: number, budget: number, cheapest: number, priciest: number): number {
  const r = monthly / budget;
  const budgetFit =
    r <= 0.6 ? 100 : r <= 1 ? 100 - ((r - 0.6) / 0.4) * 30 : r <= 1.5 ? 70 - ((r - 1) / 0.5) * 70 : 0;
  const relative = priciest === cheapest ? 100 : 100 - ((monthly - cheapest) / (priciest - cheapest)) * 100;
  return clamp(Math.round(0.7 * budgetFit + 0.3 * relative));
}

export function teamFitScore(req: Requirements, provider: ProviderProfile, pattern: PatternProfile): number {
  const providerSkill = SKILL_POINTS[req.team.providerSkills[provider.id]];
  const patternSkill = SKILL_POINTS[req.team.techSkills[pattern.skill]];
  const iacBonus = req.team.techSkills.terraform >= 2 ? 5 : 0;
  const capacity = OPS_CAPACITY_LEVEL[req.team.opsCapacity];
  const opsFit = clamp(100 - Math.max(0, pattern.opsBurden - capacity) * 35);
  return clamp(Math.round(0.45 * providerSkill + 0.3 * patternSkill + 0.25 * opsFit + iacBonus));
}

export function scaleFitScore(req: Requirements, provider: ProviderProfile, pattern: PatternProfile): number {
  const { peakRps, trafficPattern, availabilityTarget } = req.scale;
  let score: number;
  switch (pattern.id) {
    case 'serverless':
      score = trafficPattern === 'spiky' ? 95 : trafficPattern === 'business_hours' ? 85 : 72;
      if (trafficPattern === 'steady' && peakRps >= 500) score -= 15;
      if (peakRps >= 5000) score -= 10;
      break;
    case 'container_paas':
      score = 90;
      if (peakRps >= 10_000) score -= 10;
      break;
    case 'kubernetes':
      score = peakRps < 50 ? 55 : peakRps < 200 ? 75 : 95;
      break;
    case 'vm':
      score = trafficPattern === 'steady' ? 90 : trafficPattern === 'business_hours' ? 75 : 60;
      break;
  }
  if (!provider.multiAz && availabilityTarget >= 99.95) score -= 20;
  return clamp(score);
}

export function speedScore(req: Requirements, provider: ProviderProfile, pattern: PatternProfile): number {
  const skill = req.team.providerSkills[provider.id];
  return clamp(Math.round(pattern.speed + (skill - 1.5) * 6));
}

export function overallScore(
  req: Requirements,
  provider: ProviderProfile,
  parts: Omit<Scores, 'overall'>,
  limitedFrameworks: number,
): number {
  const p = req.preferences.priorities;
  let weighted = parts.scaleFit * SCALE_FIT_WEIGHT;
  let total = SCALE_FIT_WEIGHT;
  for (const key of PRIORITY_KEYS) {
    weighted += parts[key] * p[key];
    total += p[key];
  }
  let overall = weighted / total;
  overall -= limitedFrameworks * 5;
  if (req.preferences.preferredProviders.includes(provider.id)) overall += 5;
  return clamp(Math.round(overall));
}

/** The two dimensions where a candidate contributes most to its weighted score. */
export function topDrivers(req: Requirements, scores: Scores): PriorityKey[] {
  const p = req.preferences.priorities;
  return [...PRIORITY_KEYS].sort((a, b) => scores[b] * p[b] - scores[a] * p[a]).slice(0, 2);
}
