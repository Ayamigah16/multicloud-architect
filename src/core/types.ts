/**
 * Core domain vocabulary shared by the engine, document renderers, CLI and UI.
 */

export const PROVIDER_IDS = ['aws', 'gcp', 'azure', 'oci', 'digitalocean'] as const;
export type ProviderId = (typeof PROVIDER_IDS)[number];

export const PATTERN_IDS = ['serverless', 'container_paas', 'kubernetes', 'vm'] as const;
export type PatternId = (typeof PATTERN_IDS)[number];

export const COMPLIANCE_FRAMEWORKS = ['hipaa', 'pci_dss', 'soc2', 'iso27001', 'gdpr', 'fedramp'] as const;
export type ComplianceFramework = (typeof COMPLIANCE_FRAMEWORKS)[number];

export const COMPLIANCE_LABELS: Record<ComplianceFramework, string> = {
  hipaa: 'HIPAA',
  pci_dss: 'PCI DSS',
  soc2: 'SOC 2',
  iso27001: 'ISO 27001',
  gdpr: 'GDPR',
  fedramp: 'FedRAMP',
};

/** Frameworks that impose technical controls strict enough to force a WAF, private networking and long log retention. */
export const REGULATED_FRAMEWORKS: readonly ComplianceFramework[] = ['hipaa', 'pci_dss', 'fedramp'];

export const GEOGRAPHIES = ['any', 'us', 'canada', 'eu', 'uk', 'apac', 'latam', 'middle_east', 'africa'] as const;
export type Geography = (typeof GEOGRAPHIES)[number];

export const GEOGRAPHY_LABELS: Record<Geography, string> = {
  any: 'No residency requirement',
  us: 'United States',
  canada: 'Canada',
  eu: 'European Union',
  uk: 'United Kingdom',
  apac: 'Asia-Pacific',
  latam: 'Latin America',
  middle_east: 'Middle East',
  africa: 'Africa',
};

export const TRAFFIC_PATTERNS = ['steady', 'business_hours', 'spiky'] as const;
export type TrafficPattern = (typeof TRAFFIC_PATTERNS)[number];

export const TRAFFIC_LABELS: Record<TrafficPattern, string> = {
  steady: 'Steady (24×7)',
  business_hours: 'Business hours',
  spiky: 'Spiky / event-driven',
};

export const WORKLOAD_TYPES = ['web_app', 'api_backend', 'ecommerce', 'mobile_backend', 'internal_tool'] as const;
export type WorkloadType = (typeof WORKLOAD_TYPES)[number];

export const WORKLOAD_LABELS: Record<WorkloadType, string> = {
  web_app: 'Web application / SaaS',
  api_backend: 'API backend',
  ecommerce: 'E-commerce',
  mobile_backend: 'Mobile backend',
  internal_tool: 'Internal business tool',
};

export const AVAILABILITY_TARGETS = [99.5, 99.9, 99.95, 99.99] as const;
export type AvailabilityTarget = (typeof AVAILABILITY_TARGETS)[number];

export const TECH_SKILLS = ['kubernetes', 'serverless', 'containers', 'linux', 'terraform'] as const;
export type TechSkill = (typeof TECH_SKILLS)[number];

export const TECH_SKILL_LABELS: Record<TechSkill, string> = {
  kubernetes: 'Kubernetes',
  serverless: 'Serverless / FaaS',
  containers: 'Containers (Docker)',
  linux: 'Linux / VM administration',
  terraform: 'Infrastructure as Code',
};

/** 0 = none, 1 = basic, 2 = proficient, 3 = expert */
export type SkillLevel = 0 | 1 | 2 | 3;
export const SKILL_LABELS = ['None', 'Basic', 'Proficient', 'Expert'] as const;

export const OPS_CAPACITIES = ['none', 'part_time', 'dedicated'] as const;
export type OpsCapacity = (typeof OPS_CAPACITIES)[number];

export const OPS_LABELS: Record<OpsCapacity, string> = {
  none: 'No dedicated operations staff',
  part_time: 'Part-time DevOps',
  dedicated: 'Dedicated SRE / platform team',
};

export const PRIORITY_KEYS = ['cost', 'security', 'teamFit', 'portability', 'speed'] as const;
export type PriorityKey = (typeof PRIORITY_KEYS)[number];

export const PRIORITY_LABELS: Record<PriorityKey, string> = {
  cost: 'Cost efficiency',
  security: 'Security & compliance',
  teamFit: 'Fit with team skills',
  portability: 'Portability / avoid lock-in',
  speed: 'Speed to market',
};

export type ComplianceStatus = 'full' | 'limited' | 'none';

export type ComponentId =
  | 'compute'
  | 'control_plane'
  | 'ingress'
  | 'database'
  | 'cache'
  | 'object_storage'
  | 'cdn'
  | 'queue'
  | 'waf'
  | 'nat'
  | 'logging'
  | 'secrets'
  | 'posture'
  | 'backup'
  | 'dr'
  | 'regulated_region'
  | 'egress'
  | 'support';
