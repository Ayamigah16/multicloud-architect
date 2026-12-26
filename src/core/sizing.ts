import type { Requirements } from './requirements';
import { COMPLIANCE_LABELS, REGULATED_FRAMEWORKS, type PatternId, type TrafficPattern, type WorkloadType } from './types';

export const HOURS_PER_MONTH = 730;
export const SECONDS_PER_MONTH = HOURS_PER_MONTH * 3600;

/** Average load as a fraction of peak. */
const AVERAGE_LOAD: Record<TrafficPattern, number> = { steady: 0.6, business_hours: 0.3, spiky: 0.15 };
/** Share of peak capacity an autoscaled VM/Kubernetes fleet keeps running on average. */
const PROVISIONED_SHARE: Record<TrafficPattern, number> = { steady: 0.9, business_hours: 0.6, spiky: 0.5 };
/** Share of peak capacity billed on a scale-to-zero container platform. */
const ACTIVE_SHARE: Record<TrafficPattern, number> = { steady: 0.75, business_hours: 0.4, spiky: 0.25 };
/** Sustained requests/second one vCPU handles for a typical stack of this workload type. */
const RPS_PER_VCPU: Record<WorkloadType, number> = {
  web_app: 40,
  api_backend: 60,
  ecommerce: 35,
  mobile_backend: 55,
  internal_tool: 40,
};
const HEADROOM = 1.3;
const NODE_VCPU = 2;
const CONTAINER_GB_PER_VCPU = 2;
const FUNCTION_SECONDS = 0.15;
const FUNCTION_GB = 0.5;
const K8S_SYSTEM_OVERHEAD = 1.15;

export const DB_TIERS = [
  { label: '2 vCPU / 8 GiB', multiplier: 1 },
  { label: '4 vCPU / 16 GiB', multiplier: 2 },
  { label: '8 vCPU / 32 GiB', multiplier: 4 },
  { label: '16 vCPU / 64 GiB', multiplier: 8 },
] as const;

export interface ComputeSizing {
  /** 2-vCPU nodes provisioned on average (VM / Kubernetes). */
  nodes: number;
  minNodes: number;
  maxNodes: number;
  /** Average vCPUs billed (container PaaS). */
  avgVcpu: number;
  vcpuHours: number;
  gbHours: number;
  /** Serverless execution. */
  gbSeconds: number;
  /** Node-equivalents used to price per-host security tooling. */
  postureNodes: number;
  detail: string;
}

export interface Sizing {
  avgRps: number;
  monthlyRequests: number;
  requestsMillions: number;
  peakVcpu: number;
  compute: ComputeSizing;
  db: { tierIndex: number; label: string; multiplier: number; ha: boolean; storageGb: number };
  cache: { enabled: boolean; multiplier: number; ha: boolean };
  cdn: { enabled: boolean; gb: number };
  originEgressGb: number;
  objectStorageGb: number;
  queue: { enabled: boolean; millions: number };
  waf: { required: boolean; reasons: string[] };
  nat: { required: boolean; gb: number };
  logsGb: number;
  multiRegion: boolean;
  regulated: boolean;
  fedramp: boolean;
  premiumSupport: boolean;
}

function round(n: number, dp = 1): number {
  const f = 10 ** dp;
  return Math.round(n * f) / f;
}

export function isRegulated(req: Requirements): boolean {
  return req.compliance.frameworks.some((f) => REGULATED_FRAMEWORKS.includes(f));
}

function tierFor(value: number, thresholds: number[]): number {
  const idx = thresholds.findIndex((t) => value < t);
  return idx === -1 ? thresholds.length : idx;
}

export function sizeCompute(req: Requirements, pattern: PatternId): ComputeSizing {
  const { peakRps, trafficPattern, availabilityTarget } = req.scale;
  const peakVcpu = Math.max(1, (peakRps / RPS_PER_VCPU[req.project.workloadType]) * HEADROOM);
  const peakNodes = Math.max(1, Math.ceil(peakVcpu / NODE_VCPU));
  const ha = availabilityTarget >= 99.9;
  const empty = { nodes: 0, minNodes: 0, maxNodes: 0, avgVcpu: 0, vcpuHours: 0, gbHours: 0, gbSeconds: 0 };

  switch (pattern) {
    case 'vm': {
      const minNodes = ha ? 2 : 1;
      const nodes = Math.max(minNodes, Math.ceil(peakNodes * PROVISIONED_SHARE[trafficPattern]));
      const maxNodes = Math.max(nodes, peakNodes);
      return {
        ...empty,
        nodes,
        minNodes,
        maxNodes,
        postureNodes: nodes,
        detail: `~${nodes} × 2 vCPU / 8 GiB instances on average (autoscaling ${minNodes}–${maxNodes})`,
      };
    }
    case 'kubernetes': {
      const minNodes = availabilityTarget >= 99.95 ? 3 : 2;
      const nodes = Math.max(minNodes, Math.ceil(peakNodes * PROVISIONED_SHARE[trafficPattern] * K8S_SYSTEM_OVERHEAD));
      const maxNodes = Math.max(nodes, Math.ceil(peakNodes * K8S_SYSTEM_OVERHEAD));
      return {
        ...empty,
        nodes,
        minNodes,
        maxNodes,
        postureNodes: nodes,
        detail: `~${nodes} × 2 vCPU / 8 GiB worker nodes on average (cluster autoscaler ${minNodes}–${maxNodes})`,
      };
    }
    case 'container_paas': {
      const minInstances = ha ? 2 : 1;
      const avgVcpu = round(Math.max(minInstances, peakVcpu * ACTIVE_SHARE[trafficPattern]), 2);
      const vcpuHours = Math.round(avgVcpu * HOURS_PER_MONTH);
      const gbHours = vcpuHours * CONTAINER_GB_PER_VCPU;
      return {
        ...empty,
        avgVcpu,
        vcpuHours,
        gbHours,
        postureNodes: Math.max(1, Math.ceil(avgVcpu / NODE_VCPU)),
        detail: `~${avgVcpu} vCPU / ${round(avgVcpu * CONTAINER_GB_PER_VCPU)} GiB billed on average (min ${minInstances} instances, scales to ~${Math.ceil(peakVcpu)} vCPU at peak)`,
      };
    }
    case 'serverless': {
      const monthlyRequests = peakRps * AVERAGE_LOAD[trafficPattern] * SECONDS_PER_MONTH;
      const gbSeconds = Math.round(monthlyRequests * FUNCTION_SECONDS * FUNCTION_GB);
      return {
        ...empty,
        gbSeconds,
        postureNodes: 1,
        detail: `${round(monthlyRequests / 1e6)}M invocations/month at ~${FUNCTION_SECONDS * 1000} ms / ${FUNCTION_GB * 1024} MB (${round(gbSeconds / 1e6, 2)}M GB-seconds)`,
      };
    }
  }
}

export function sizeWorkload(req: Requirements, pattern: PatternId): Sizing {
  const { peakRps, trafficPattern, availabilityTarget } = req.scale;
  const frameworks = req.compliance.frameworks;
  const regulated = isRegulated(req);
  const fedramp = frameworks.includes('fedramp');

  const avgRps = peakRps * AVERAGE_LOAD[trafficPattern];
  const monthlyRequests = avgRps * SECONDS_PER_MONTH;
  const requestsMillions = monthlyRequests / 1e6;
  const peakVcpu = Math.max(1, (peakRps / RPS_PER_VCPU[req.project.workloadType]) * HEADROOM);
  const compute = sizeCompute(req, pattern);

  const dbTierIndex = Math.max(
    tierFor(peakRps, [300, 1500, 5000]),
    tierFor(req.data.databaseGb, [250, 1000, 4000]),
  );
  const dbTier = DB_TIERS[Math.min(dbTierIndex, DB_TIERS.length - 1)]!;

  const cdnEnabled = req.features.cdn;
  const cdnGb = cdnEnabled ? req.data.monthlyEgressGb * 0.7 : 0;
  const originEgressGb = req.data.monthlyEgressGb - cdnGb;

  const wafReasons: string[] = [];
  for (const f of frameworks) {
    if (REGULATED_FRAMEWORKS.includes(f)) wafReasons.push(`required for ${COMPLIANCE_LABELS[f]}`);
  }
  if (req.compliance.waf) wafReasons.push('requested by client');

  // Workloads on VMs/Kubernetes always live in private subnets. Managed platforms only need
  // controlled egress when regulated data is in scope.
  const natRequired = pattern === 'vm' || pattern === 'kubernetes' || regulated;
  // ~0.5 KB of logs per request for the first 100M requests; beyond that, access logs are sampled
  // (~50 bytes/request effective), as any team at that scale does to keep log bills sane.
  const requestLogsGb = Math.min(requestsMillions, 100) * 0.5 + Math.max(0, requestsMillions - 100) * 0.05;
  const logsGb = Math.max(5, (requestLogsGb + compute.postureNodes * 5) * (regulated ? 1.5 : 1));

  return {
    avgRps: round(avgRps),
    monthlyRequests: Math.round(monthlyRequests),
    requestsMillions: round(requestsMillions, 2),
    peakVcpu: round(peakVcpu),
    compute,
    db: {
      tierIndex: dbTierIndex,
      label: dbTier.label,
      multiplier: dbTier.multiplier,
      ha: availabilityTarget >= 99.9,
      storageGb: req.data.databaseGb,
    },
    cache: {
      enabled: req.features.cache,
      multiplier: peakRps > 3000 ? 2 : 1,
      ha: availabilityTarget >= 99.95,
    },
    cdn: { enabled: cdnEnabled, gb: round(cdnGb) },
    originEgressGb: round(originEgressGb),
    objectStorageGb: req.data.objectStorageGb,
    queue: {
      enabled: req.features.asyncProcessing,
      millions: round(Math.max(1, requestsMillions * 0.25), 2),
    },
    waf: { required: wafReasons.length > 0, reasons: wafReasons },
    nat: { required: natRequired, gb: round(originEgressGb * 0.1 + 20) },
    logsGb: round(logsGb),
    multiRegion: req.scale.multiRegion || availabilityTarget >= 99.99,
    regulated,
    fedramp,
    premiumSupport: availabilityTarget >= 99.95 || regulated || req.budget.monthlyUsd >= 10_000,
  };
}

/**
 * Rough peak requests/second from monthly active users, for teams that don't know their traffic yet.
 * Assumes 30% daily actives, ~150 requests per active user per day, and a peak 4× the daily average.
 */
export function estimatePeakRpsFromUsers(monthlyActiveUsers: number, pattern: TrafficPattern): number {
  const peakToAverage = pattern === 'steady' ? 2 : pattern === 'business_hours' ? 4 : 8;
  const avg = (monthlyActiveUsers * 0.3 * 150) / 86_400;
  return Math.max(5, Math.round(avg * peakToAverage));
}
