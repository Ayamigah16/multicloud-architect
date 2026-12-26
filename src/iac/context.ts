import type { ArchitectureOption } from '../core/engine';
import type { Requirements } from '../core/requirements';
import type { Geography, PatternId, ProviderId } from '../core/types';
import { slug } from './hcl';

export interface TerraformFile {
  path: string;
  content: string;
}

export interface TerraformProject {
  /** Directory name, e.g. `option-a-aws-managed-containers`. */
  name: string;
  title: string;
  provider: ProviderId;
  pattern: PatternId;
  files: TerraformFile[];
  resourceCount: number;
}

/** Everything a provider generator needs, derived once from the proposal. */
export interface IacContext {
  option: ArchitectureOption;
  req: Requirements;
  /** Resource name prefix: lowercase, hyphenated, ≤ 20 chars. */
  name: string;
  region: string;
  drRegion: string;
  regionNote?: string;
  flags: {
    cdn: boolean;
    waf: boolean;
    cache: boolean;
    queue: boolean;
    nat: boolean;
    regulated: boolean;
    fedramp: boolean;
    dr: boolean;
    dbHa: boolean;
    cacheHa: boolean;
    /** Availability ≥ 99.9%: spread across zones, at least two instances. */
    ha: boolean;
  };
  compute: { min: number; desired: number; max: number };
  db: { tier: number; storageGb: number; maxStorageGb: number; backupDays: number };
  cacheSize: 1 | 2;
  logRetentionDays: number;
  tags: Record<string, string>;
}

const REGIONS: Record<ProviderId, Partial<Record<Geography, [primary: string, dr: string]>> & { any: [string, string] }> = {
  aws: {
    any: ['us-east-1', 'us-west-2'],
    us: ['us-east-1', 'us-west-2'],
    canada: ['ca-central-1', 'ca-west-1'],
    eu: ['eu-west-1', 'eu-central-1'],
    uk: ['eu-west-2', 'eu-west-1'],
    apac: ['ap-southeast-1', 'ap-southeast-2'],
    latam: ['sa-east-1', 'us-east-1'],
    middle_east: ['me-central-1', 'me-south-1'],
    africa: ['af-south-1', 'eu-west-1'],
  },
  gcp: {
    any: ['us-central1', 'us-east1'],
    us: ['us-central1', 'us-east1'],
    canada: ['northamerica-northeast1', 'northamerica-northeast2'],
    eu: ['europe-west1', 'europe-west4'],
    uk: ['europe-west2', 'europe-west1'],
    apac: ['asia-southeast1', 'asia-east1'],
    latam: ['southamerica-east1', 'southamerica-west1'],
    middle_east: ['me-central1', 'me-west1'],
    africa: ['africa-south1', 'europe-west1'],
  },
  azure: {
    any: ['eastus2', 'centralus'],
    us: ['eastus2', 'centralus'],
    canada: ['canadacentral', 'canadaeast'],
    eu: ['westeurope', 'northeurope'],
    uk: ['uksouth', 'ukwest'],
    apac: ['southeastasia', 'eastasia'],
    latam: ['brazilsouth', 'southcentralus'],
    middle_east: ['uaenorth', 'uaecentral'],
    africa: ['southafricanorth', 'southafricawest'],
  },
  oci: {
    any: ['us-ashburn-1', 'us-phoenix-1'],
    us: ['us-ashburn-1', 'us-phoenix-1'],
    canada: ['ca-toronto-1', 'ca-montreal-1'],
    eu: ['eu-frankfurt-1', 'eu-amsterdam-1'],
    uk: ['uk-london-1', 'uk-cardiff-1'],
    apac: ['ap-singapore-1', 'ap-tokyo-1'],
    latam: ['sa-saopaulo-1', 'sa-vinhedo-1'],
    middle_east: ['me-dubai-1', 'me-jeddah-1'],
    africa: ['af-johannesburg-1', 'eu-frankfurt-1'],
  },
  digitalocean: {
    any: ['nyc3', 'sfo3'],
    us: ['nyc3', 'sfo3'],
    canada: ['tor1', 'nyc3'],
    eu: ['fra1', 'ams3'],
    uk: ['lon1', 'ams3'],
    apac: ['sgp1', 'syd1'],
  },
};

/** DR regions that leave the primary geography, which matters for data residency. */
const CROSS_BORDER_DR = new Set(['aws:latam', 'aws:africa', 'gcp:africa', 'oci:africa', 'azure:latam', 'digitalocean:canada', 'digitalocean:uk']);

export function buildContext(option: ArchitectureOption, req: Requirements): IacContext {
  const provider = option.provider.id;
  const geo = req.compliance.dataResidency;
  const fedramp = option.sizing.fedramp;
  let [region, drRegion] = REGIONS[provider][geo] ?? REGIONS[provider].any;
  let regionNote: string | undefined;
  if (fedramp && provider === 'aws') {
    [region, drRegion] = ['us-gov-west-1', 'us-gov-east-1'];
    regionNote = 'FedRAMP: regions default to AWS GovCloud (US), which needs a separate GovCloud account.';
  } else if (fedramp && provider === 'azure') {
    [region, drRegion] = ['usgovvirginia', 'usgovtexas'];
    regionNote = 'FedRAMP: regions default to Azure Government; set `environment = "usgovernment"` on the provider.';
  } else if (fedramp) {
    regionNote = 'FedRAMP: deploy into the provider’s government / assured-workloads boundary before applying.';
  }
  if (option.sizing.multiRegion && CROSS_BORDER_DR.has(`${provider}:${geo}`)) {
    regionNote = [regionNote, `The default DR region (${drRegion}) is outside the primary geography — confirm it satisfies data-residency requirements.`]
      .filter(Boolean)
      .join(' ');
  }

  const s = option.sizing;
  const ha = req.scale.availabilityTarget >= 99.9;
  let compute: IacContext['compute'];
  if (option.pattern.id === 'vm' || option.pattern.id === 'kubernetes') {
    compute = { min: s.compute.minNodes, desired: s.compute.nodes, max: Math.max(s.compute.maxNodes, s.compute.nodes) };
  } else {
    // Container platforms run 1 vCPU / 2 GiB replicas; serverless uses these as concurrency hints.
    const min = ha ? 2 : 1;
    const desired = Math.max(min, Math.ceil(s.compute.avgVcpu || min));
    compute = { min, desired, max: Math.max(desired, Math.ceil(s.peakVcpu)) };
  }

  return {
    option,
    req,
    name: slug(req.project.name, 20),
    region,
    drRegion,
    regionNote,
    flags: {
      cdn: s.cdn.enabled,
      waf: s.waf.required,
      cache: s.cache.enabled,
      queue: s.queue.enabled,
      nat: s.nat.required,
      regulated: s.regulated,
      fedramp,
      dr: s.multiRegion,
      dbHa: s.db.ha,
      cacheHa: s.cache.ha,
      ha,
    },
    compute,
    db: {
      tier: Math.min(s.db.tierIndex, 3),
      storageGb: Math.max(20, Math.ceil(s.db.storageGb)),
      maxStorageGb: Math.max(100, Math.ceil(s.db.storageGb * 3)),
      backupDays: s.regulated ? 35 : 7,
    },
    cacheSize: s.cache.multiplier >= 2 ? 2 : 1,
    logRetentionDays: s.regulated ? 365 : 30,
    tags: {
      project: slug(req.project.name, 40),
      client: slug(req.project.client, 40),
      environment: 'prod',
      'managed-by': 'terraform',
      'generated-by': 'multicloud-architect',
    },
  };
}
