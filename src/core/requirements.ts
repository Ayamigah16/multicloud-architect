import { z } from 'zod';
import {
  COMPLIANCE_FRAMEWORKS,
  GEOGRAPHIES,
  OPS_CAPACITIES,
  PATTERN_IDS,
  PROVIDER_IDS,
  TRAFFIC_PATTERNS,
  WORKLOAD_TYPES,
  type SkillLevel,
} from './types';

const skill = z
  .number()
  .int()
  .min(0)
  .max(3)
  .transform((v) => v as SkillLevel);

const priority = z.number().int().min(1).max(5);

const providerSkills = z.object({
  aws: skill,
  gcp: skill,
  azure: skill,
  oci: skill,
  digitalocean: skill,
});

const techSkills = z.object({
  kubernetes: skill,
  serverless: skill,
  containers: skill,
  linux: skill,
  terraform: skill,
});

const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Must be a hex colour like #1f6feb');

export const requirementsSchema = z.object({
  project: z.object({
    name: z.string().trim().min(1, 'Project name is required').max(120),
    client: z.string().trim().min(1, 'Client name is required').max(120),
    summary: z.string().max(2000),
    workloadType: z.enum(WORKLOAD_TYPES),
  }),
  consultant: z.object({
    name: z.string().max(120),
    company: z.string().max(120),
    email: z.string().max(200),
    /** Day rate used to price the implementation engagement. 0 hides engagement pricing. */
    dailyRateUsd: z.number().min(0).max(20000),
  }),
  scale: z.object({
    monthlyActiveUsers: z.number().int().min(0),
    peakRps: z.number().min(1, 'Peak requests/second must be at least 1').max(1_000_000),
    trafficPattern: z.enum(TRAFFIC_PATTERNS),
    availabilityTarget: z.union([z.literal(99.5), z.literal(99.9), z.literal(99.95), z.literal(99.99)]),
    multiRegion: z.boolean(),
  }),
  data: z.object({
    databaseGb: z.number().min(1).max(100_000),
    objectStorageGb: z.number().min(0).max(10_000_000),
    monthlyEgressGb: z.number().min(0).max(10_000_000),
  }),
  features: z.object({
    cdn: z.boolean(),
    cache: z.boolean(),
    asyncProcessing: z.boolean(),
  }),
  budget: z.object({
    monthlyUsd: z.number().positive('Monthly budget must be greater than 0'),
    /** One-off implementation budget. 0 = not specified. */
    implementationUsd: z.number().min(0),
  }),
  compliance: z.object({
    frameworks: z.array(z.enum(COMPLIANCE_FRAMEWORKS)),
    dataResidency: z.enum(GEOGRAPHIES),
    /** Force a WAF even when no regulated framework demands one. */
    waf: z.boolean(),
  }),
  team: z.object({
    providerSkills,
    techSkills,
    opsCapacity: z.enum(OPS_CAPACITIES),
    size: z.number().int().min(1).max(1000),
  }),
  preferences: z.object({
    priorities: z.object({
      cost: priority,
      security: priority,
      teamFit: priority,
      portability: priority,
      speed: priority,
    }),
    preferredProviders: z.array(z.enum(PROVIDER_IDS)),
    excludedProviders: z.array(z.enum(PROVIDER_IDS)),
    excludedPatterns: z.array(z.enum(PATTERN_IDS)),
    optionCount: z.union([z.literal(2), z.literal(3)]),
  }),
  branding: z.object({
    accentColor: hexColor,
  }),
});

export type Requirements = z.output<typeof requirementsSchema>;
export type RequirementsInput = z.input<typeof requirementsSchema>;

type DeepPartial<T> = T extends readonly unknown[] ? T : T extends object ? { [K in keyof T]?: DeepPartial<T[K]> } : T;
export type PartialRequirements = DeepPartial<RequirementsInput>;

export const DEFAULT_REQUIREMENTS: RequirementsInput = {
  project: {
    name: 'Cloud Platform Modernisation',
    client: 'Acme Corp',
    summary: '',
    workloadType: 'web_app',
  },
  consultant: { name: '', company: '', email: '', dailyRateUsd: 0 },
  scale: {
    monthlyActiveUsers: 20_000,
    peakRps: 150,
    trafficPattern: 'business_hours',
    availabilityTarget: 99.9,
    multiRegion: false,
  },
  data: { databaseGb: 100, objectStorageGb: 500, monthlyEgressGb: 500 },
  features: { cdn: true, cache: true, asyncProcessing: false },
  budget: { monthlyUsd: 3000, implementationUsd: 0 },
  compliance: { frameworks: [], dataResidency: 'any', waf: false },
  team: {
    providerSkills: { aws: 1, gcp: 0, azure: 0, oci: 0, digitalocean: 0 },
    techSkills: { kubernetes: 0, serverless: 1, containers: 2, linux: 2, terraform: 1 },
    opsCapacity: 'part_time',
    size: 4,
  },
  preferences: {
    priorities: { cost: 4, security: 4, teamFit: 4, portability: 2, speed: 3 },
    preferredProviders: [],
    excludedProviders: [],
    excludedPatterns: [],
    optionCount: 3,
  },
  branding: { accentColor: '#1f4e79' },
};

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Recursively merges `override` onto `base`. Arrays and primitives in `override` replace those in `base`. */
export function deepMerge<T>(base: T, override: unknown): T {
  if (!isPlainObject(base) || !isPlainObject(override)) {
    return (override === undefined ? base : override) as T;
  }
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(override)) {
    if (value === undefined) continue;
    out[key] = isPlainObject(value) && isPlainObject(out[key]) ? deepMerge(out[key], value) : value;
  }
  return out as T;
}

export type ValidationResult =
  | { ok: true; value: Requirements }
  | { ok: false; errors: { path: string; message: string }[] };

/** Fills omitted fields from defaults, then validates. Accepts partial input from JSON files or the UI. */
export function parseRequirements(input: unknown): ValidationResult {
  const merged = deepMerge(DEFAULT_REQUIREMENTS, input ?? {});
  const result = requirementsSchema.safeParse(merged);
  if (result.success) return { ok: true, value: result.data };
  return {
    ok: false,
    errors: result.error.issues.map((issue) => ({
      path: issue.path.join('.'),
      message: issue.message,
    })),
  };
}

/** Like parseRequirements but throws a readable error. */
export function requireValid(input: unknown): Requirements {
  const result = parseRequirements(input);
  if (!result.ok) {
    const detail = result.errors.map((e) => `  - ${e.path || '(root)'}: ${e.message}`).join('\n');
    throw new Error(`Invalid project requirements:\n${detail}`);
  }
  return result.value;
}
