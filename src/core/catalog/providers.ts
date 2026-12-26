import type { ComplianceFramework, ComplianceStatus, Geography, PatternId, ProviderId } from '../types';

/**
 * Indicative on-demand list prices (USD) for a reference region (US East or nearest equivalent).
 *
 * These are planning-grade figures intended for early-stage proposals, NOT quotes. Prices change
 * frequently and vary by region; always validate with the provider's own calculator before a client
 * signs anything. Update PRICING_AS_OF whenever figures are refreshed.
 */
export const PRICING_AS_OF = '2026-11';

/**
 * `standard` is business-hours developer support; `premium` is the cheapest tier offering roughly
 * one-hour response for production-down incidents, so tiers are comparable across providers.
 */
export interface SupportTier {
  name: string;
  minMonthly: number;
  /** Fraction of monthly usage charged on top of the minimum (greater-of model). */
  percent: number;
}

export interface ProviderPricing {
  /** General-purpose VM, 2 vCPU / 8 GiB, Linux, on-demand, per month. */
  computeNodeMonthly: number;
  /** Discount applied automatically by the provider for full-month VM usage (e.g. GCP sustained-use). */
  automaticComputeDiscount: number;
  /** Production-grade (SLA-backed) managed Kubernetes control plane, per cluster per month. */
  k8sControlPlaneMonthly: number;
  containerVcpuHour: number;
  containerGbHour: number;
  functionPerMillionRequests: number;
  functionPerGbSecond: number;
  apiGatewayPerMillion: number;
  loadBalancerMonthly: number;
  loadBalancerPerGb: number;
  /** Managed PostgreSQL, ~2 vCPU / 8 GiB, single zone, per month. Larger tiers scale linearly. */
  dbSmallMonthly: number;
  dbStoragePerGb: number;
  /** Managed Redis/Valkey-compatible cache, ~6 GB, single node, per month. */
  cacheSmallMonthly: number;
  objectStorageBaseMonthly: number;
  objectStorageFreeGb: number;
  objectStoragePerGb: number;
  cdnBaseMonthly: number;
  cdnFreeGb: number;
  cdnPerGb: number;
  egressFreeGb: number;
  egressPerGb: number;
  queueBaseMonthly: number;
  queuePerMillion: number;
  wafBaseMonthly: number;
  wafPerMillion: number;
  /** Highly-available NAT configuration for private subnets, per month. */
  natMonthly: number;
  natPerGb: number;
  logsFreeGb: number;
  logsPerGb: number;
  /** Secrets manager + KMS for a typical workload (~20 secrets, 2 keys). */
  secretsMonthly: number;
  postureBaseMonthly: number;
  posturePerNodeMonthly: number;
  backupPerGb: number;
}

export interface ServiceCatalog {
  compute: Record<PatternId, string>;
  controlPlane: string;
  ingress: Record<PatternId, string>;
  database: string;
  cache: string;
  objectStorage: string;
  cdn: string;
  queue: string;
  waf: string;
  nat: string;
  logging: string;
  secrets: string;
  posture: string;
  iac: string;
  identity: string;
  patching: string;
}

export type ThirdPartyComponent = 'cdn' | 'waf' | 'queue' | 'logging' | 'secrets' | 'posture' | 'nat';

export interface ProviderProfile {
  id: ProviderId;
  name: string;
  shortName: string;
  color: string;
  tier: 'hyperscaler' | 'alternative';
  geographies: Geography[];
  /** False when regions do not offer multiple independent availability zones. */
  multiAz: boolean;
  compliance: Record<ComplianceFramework, { status: ComplianceStatus; note: string }>;
  /** 0–100 rating of native security tooling breadth (threat detection, CSPM, KMS, WAF, IAM). */
  securityTooling: number;
  /**
   * Whether the managed container platform exposes HTTPS ingress without a separately billed load
   * balancer, and which edge features force one to be added.
   */
  paasIngress: { included: boolean; lbRequiredFor: ('waf' | 'cdn')[] };
  services: ServiceCatalog;
  thirdParty: Partial<Record<ThirdPartyComponent, true>>;
  pricing: ProviderPricing;
  support: { standard: SupportTier; premium: SupportTier };
  commitment: { name: string; discount: number };
  /** Uplift on usage when deploying into government/sovereign regions for FedRAMP. */
  regulatedRegionUplift: number;
  regulatedRegionName: string;
  security: {
    strengths: string[];
    tradeoffs: { risk: string; mitigation: string }[];
  };
}

const ALL_GEOS: Geography[] = ['us', 'canada', 'eu', 'uk', 'apac', 'latam', 'middle_east', 'africa'];

const full = (note: string) => ({ status: 'full' as const, note });
const limited = (note: string) => ({ status: 'limited' as const, note });
const none = (note: string) => ({ status: 'none' as const, note });

export const PROVIDERS: Record<ProviderId, ProviderProfile> = {
  aws: {
    id: 'aws',
    name: 'Amazon Web Services',
    shortName: 'AWS',
    color: '#ff9900',
    tier: 'hyperscaler',
    geographies: ALL_GEOS,
    multiAz: true,
    compliance: {
      hipaa: full('BAA available; use HIPAA-eligible services only.'),
      pci_dss: full('PCI DSS Level 1 service provider.'),
      soc2: full('SOC 1/2/3 reports via AWS Artifact.'),
      iso27001: full('ISO 27001/27017/27018 certified.'),
      gdpr: full('DPA included; EU regions available.'),
      fedramp: full('FedRAMP High in GovCloud (US); Moderate in US East/West.'),
    },
    securityTooling: 95,
    paasIngress: { included: false, lbRequiredFor: [] },
    services: {
      compute: {
        serverless: 'AWS Lambda',
        container_paas: 'Amazon ECS on AWS Fargate',
        kubernetes: 'Amazon EKS (managed node groups)',
        vm: 'Amazon EC2 Auto Scaling group',
      },
      controlPlane: 'Amazon EKS control plane',
      ingress: {
        serverless: 'Amazon API Gateway (HTTP API)',
        container_paas: 'Application Load Balancer',
        kubernetes: 'Application Load Balancer (AWS Load Balancer Controller)',
        vm: 'Application Load Balancer',
      },
      database: 'Amazon RDS for PostgreSQL',
      cache: 'Amazon ElastiCache (Valkey)',
      objectStorage: 'Amazon S3',
      cdn: 'Amazon CloudFront',
      queue: 'Amazon SQS',
      waf: 'AWS WAF (managed rule groups)',
      nat: 'NAT Gateway (one per AZ)',
      logging: 'Amazon CloudWatch Logs & Metrics',
      secrets: 'AWS Secrets Manager + AWS KMS',
      posture: 'Amazon GuardDuty + AWS Security Hub',
      iac: 'Terraform / OpenTofu or AWS CDK',
      identity: 'AWS IAM Identity Center',
      patching: 'AWS Systems Manager Patch Manager',
    },
    thirdParty: {},
    pricing: {
      computeNodeMonthly: 73.58, // m7i.large
      automaticComputeDiscount: 0,
      k8sControlPlaneMonthly: 73,
      containerVcpuHour: 0.04048,
      containerGbHour: 0.004445,
      functionPerMillionRequests: 0.2,
      functionPerGbSecond: 0.0000166667,
      apiGatewayPerMillion: 1.0,
      loadBalancerMonthly: 16.43,
      loadBalancerPerGb: 0.008,
      dbSmallMonthly: 122.64, // db.m7g.large
      dbStoragePerGb: 0.115,
      cacheSmallMonthly: 92.3, // cache.m7g.large Valkey
      objectStorageBaseMonthly: 0,
      objectStorageFreeGb: 0,
      objectStoragePerGb: 0.023,
      cdnBaseMonthly: 0,
      cdnFreeGb: 1024,
      cdnPerGb: 0.085,
      egressFreeGb: 100,
      egressPerGb: 0.09,
      queueBaseMonthly: 0,
      queuePerMillion: 0.4,
      wafBaseMonthly: 15,
      wafPerMillion: 0.6,
      natMonthly: 65.7,
      natPerGb: 0.045,
      logsFreeGb: 5,
      logsPerGb: 0.5,
      secretsMonthly: 10,
      postureBaseMonthly: 25,
      posturePerNodeMonthly: 5,
      backupPerGb: 0.095,
    },
    support: {
      standard: { name: 'AWS Developer Support', minMonthly: 29, percent: 0.03 },
      premium: { name: 'AWS Business Support', minMonthly: 100, percent: 0.1 },
    },
    commitment: { name: '1-year Compute Savings Plan / RDS Reserved Instances', discount: 0.3 },
    regulatedRegionUplift: 0.25,
    regulatedRegionName: 'AWS GovCloud (US)',
    security: {
      strengths: [
        'Broadest native security tooling (GuardDuty, Security Hub, IAM Access Analyzer, Macie, Inspector).',
        'AWS Organizations with Service Control Policies enables strong multi-account guardrails.',
      ],
      tradeoffs: [
        {
          risk: 'The IAM policy model is powerful but complex; over-permissive policies are a common finding.',
          mitigation: 'Adopt a landing zone (Control Tower), enforce least privilege with IAM Access Analyzer.',
        },
        {
          risk: 'Many security services are billed separately and grow with usage.',
          mitigation: 'Set AWS Budgets alerts on security service spend and review monthly.',
        },
      ],
    },
  },

  gcp: {
    id: 'gcp',
    name: 'Google Cloud',
    shortName: 'GCP',
    color: '#4285f4',
    tier: 'hyperscaler',
    geographies: ALL_GEOS,
    multiAz: true,
    compliance: {
      hipaa: full('BAA available; covers listed HIPAA-eligible services.'),
      pci_dss: full('PCI DSS Level 1 service provider.'),
      soc2: full('SOC 1/2/3 reports via Compliance Reports Manager.'),
      iso27001: full('ISO 27001/27017/27018 certified.'),
      gdpr: full('Cloud Data Processing Addendum; EU regions available.'),
      fedramp: full('FedRAMP High via Assured Workloads for supported services.'),
    },
    securityTooling: 92,
    paasIngress: { included: true, lbRequiredFor: ['waf', 'cdn'] },
    services: {
      compute: {
        serverless: 'Cloud Run functions',
        container_paas: 'Cloud Run',
        kubernetes: 'Google Kubernetes Engine (Standard)',
        vm: 'Compute Engine managed instance group',
      },
      controlPlane: 'GKE control plane',
      ingress: {
        serverless: 'API Gateway',
        container_paas: 'Cloud Run HTTPS endpoint (External Application LB when WAF/CDN enabled)',
        kubernetes: 'External Application Load Balancer (GKE Gateway)',
        vm: 'External Application Load Balancer',
      },
      database: 'Cloud SQL for PostgreSQL',
      cache: 'Memorystore (Valkey/Redis)',
      objectStorage: 'Cloud Storage',
      cdn: 'Cloud CDN',
      queue: 'Pub/Sub',
      waf: 'Cloud Armor (preconfigured WAF rules)',
      nat: 'Cloud NAT',
      logging: 'Cloud Logging & Cloud Monitoring',
      secrets: 'Secret Manager + Cloud KMS',
      posture: 'Security Command Center',
      iac: 'Terraform / OpenTofu',
      identity: 'Cloud Identity / Workforce Identity Federation',
      patching: 'VM Manager (OS patch management)',
    },
    thirdParty: {},
    pricing: {
      computeNodeMonthly: 70.88, // n2-standard-2
      automaticComputeDiscount: 0.2, // sustained-use discount for full-month N2 usage
      k8sControlPlaneMonthly: 73,
      containerVcpuHour: 0.0648,
      containerGbHour: 0.0072,
      functionPerMillionRequests: 0.4,
      functionPerGbSecond: 0.0000165,
      apiGatewayPerMillion: 3.0,
      loadBalancerMonthly: 18.25,
      loadBalancerPerGb: 0.008,
      dbSmallMonthly: 101.18, // 2 vCPU / 8 GB Enterprise edition
      dbStoragePerGb: 0.17,
      cacheSmallMonthly: 118.26,
      objectStorageBaseMonthly: 0,
      objectStorageFreeGb: 0,
      objectStoragePerGb: 0.02,
      cdnBaseMonthly: 0,
      cdnFreeGb: 0,
      cdnPerGb: 0.08,
      egressFreeGb: 0,
      egressPerGb: 0.12,
      queueBaseMonthly: 0,
      queuePerMillion: 0.08,
      wafBaseMonthly: 15,
      wafPerMillion: 0.75,
      natMonthly: 10,
      natPerGb: 0.045,
      logsFreeGb: 50,
      logsPerGb: 0.5,
      secretsMonthly: 3,
      postureBaseMonthly: 0,
      posturePerNodeMonthly: 10,
      backupPerGb: 0.08,
    },
    support: {
      standard: { name: 'Google Cloud Standard Support', minMonthly: 29, percent: 0.03 },
      premium: { name: 'Google Cloud Enhanced Support', minMonthly: 500, percent: 0.03 },
    },
    commitment: { name: '1-year committed use discounts', discount: 0.3 },
    regulatedRegionUplift: 0.2,
    regulatedRegionName: 'Assured Workloads (FedRAMP High)',
    security: {
      strengths: [
        'VPC Service Controls create data-exfiltration perimeters around managed services.',
        'Encryption at rest and in transit by default; Identity-Aware Proxy enables zero-trust admin access.',
      ],
      tradeoffs: [
        {
          risk: 'IAM inheritance through folders and projects can grant broader access than intended.',
          mitigation: 'Use Organization Policies and IAM Recommender; grant roles at the lowest resource level.',
        },
        {
          risk: 'Smaller third-party compliance tooling ecosystem than AWS in some niches.',
          mitigation: 'Confirm your GRC/compliance automation tools support GCP evidence collection early.',
        },
      ],
    },
  },

  azure: {
    id: 'azure',
    name: 'Microsoft Azure',
    shortName: 'Azure',
    color: '#0078d4',
    tier: 'hyperscaler',
    geographies: ALL_GEOS,
    multiAz: true,
    compliance: {
      hipaa: full('BAA included in Product Terms for in-scope services.'),
      pci_dss: full('PCI DSS Level 1 service provider.'),
      soc2: full('SOC 1/2/3 reports via Service Trust Portal.'),
      iso27001: full('ISO 27001/27017/27018 certified.'),
      gdpr: full('DPA included; EU Data Boundary available.'),
      fedramp: full('FedRAMP High in Azure Government and Azure public cloud.'),
    },
    securityTooling: 93,
    paasIngress: { included: true, lbRequiredFor: ['waf'] },
    services: {
      compute: {
        serverless: 'Azure Functions',
        container_paas: 'Azure Container Apps',
        kubernetes: 'Azure Kubernetes Service (Standard tier)',
        vm: 'Azure Virtual Machine Scale Sets',
      },
      controlPlane: 'AKS Standard tier (uptime SLA)',
      ingress: {
        serverless: 'Azure API Management (Consumption)',
        container_paas: 'Container Apps managed ingress (Application Gateway when WAF enabled)',
        kubernetes: 'Application Gateway for Containers',
        vm: 'Azure Application Gateway v2',
      },
      database: 'Azure Database for PostgreSQL – Flexible Server',
      cache: 'Azure Managed Redis',
      objectStorage: 'Azure Blob Storage',
      cdn: 'Azure Front Door (Standard)',
      queue: 'Azure Service Bus (Standard)',
      waf: 'Azure WAF on Application Gateway (managed rule sets)',
      nat: 'Azure NAT Gateway',
      logging: 'Azure Monitor & Log Analytics',
      secrets: 'Azure Key Vault',
      posture: 'Microsoft Defender for Cloud',
      iac: 'Terraform / OpenTofu or Bicep',
      identity: 'Microsoft Entra ID (Conditional Access, PIM)',
      patching: 'Azure Update Manager',
    },
    thirdParty: {},
    pricing: {
      computeNodeMonthly: 70.08, // D2s v5
      automaticComputeDiscount: 0,
      k8sControlPlaneMonthly: 73,
      containerVcpuHour: 0.0864,
      containerGbHour: 0.0108,
      functionPerMillionRequests: 0.2,
      functionPerGbSecond: 0.000016,
      apiGatewayPerMillion: 3.5,
      loadBalancerMonthly: 146,
      loadBalancerPerGb: 0.008,
      dbSmallMonthly: 127.02, // D2ds_v5 General Purpose
      dbStoragePerGb: 0.115,
      cacheSmallMonthly: 81,
      objectStorageBaseMonthly: 0,
      objectStorageFreeGb: 0,
      objectStoragePerGb: 0.018,
      cdnBaseMonthly: 35,
      cdnFreeGb: 0,
      cdnPerGb: 0.083,
      egressFreeGb: 100,
      egressPerGb: 0.087,
      queueBaseMonthly: 10,
      queuePerMillion: 0.8,
      wafBaseMonthly: 117,
      wafPerMillion: 0,
      natMonthly: 32.85,
      natPerGb: 0.045,
      logsFreeGb: 5,
      logsPerGb: 2.3,
      secretsMonthly: 5,
      postureBaseMonthly: 15,
      posturePerNodeMonthly: 14,
      backupPerGb: 0.1,
    },
    support: {
      standard: { name: 'Azure Developer Support', minMonthly: 29, percent: 0 },
      premium: { name: 'Azure Standard Support', minMonthly: 100, percent: 0 },
    },
    commitment: { name: '1-year Azure Reservations / Savings Plan', discount: 0.33 },
    regulatedRegionUplift: 0.25,
    regulatedRegionName: 'Azure Government',
    security: {
      strengths: [
        'Native Microsoft Entra ID integration (SSO, Conditional Access, PIM) — strong fit for Microsoft 365 clients.',
        'Defender for Cloud and Microsoft Sentinel provide integrated CSPM, workload protection and SIEM.',
      ],
      tradeoffs: [
        {
          risk: 'Log Analytics ingestion pricing can make full audit logging expensive at scale.',
          mitigation: 'Route verbose logs to Basic/Auxiliary tiers with data collection rules; keep security logs in Analytics tier.',
        },
        {
          risk: 'Role assignments across management groups and subscriptions can sprawl.',
          mitigation: 'Enforce Azure Policy baselines and just-in-time elevation with PIM.',
        },
      ],
    },
  },

  oci: {
    id: 'oci',
    name: 'Oracle Cloud Infrastructure',
    shortName: 'OCI',
    color: '#c74634',
    tier: 'hyperscaler',
    geographies: ALL_GEOS,
    multiAz: true,
    compliance: {
      hipaa: full('BAA available for in-scope services.'),
      pci_dss: full('PCI DSS attestation for in-scope services.'),
      soc2: full('SOC 1/2/3 reports available.'),
      iso27001: full('ISO 27001/27017/27018 certified.'),
      gdpr: full('Data Processing Agreement; EU regions and EU Sovereign Cloud.'),
      fedramp: full('FedRAMP High in OCI US Government regions.'),
    },
    securityTooling: 84,
    paasIngress: { included: false, lbRequiredFor: [] },
    services: {
      compute: {
        serverless: 'OCI Functions',
        container_paas: 'OCI Container Instances',
        kubernetes: 'OCI Kubernetes Engine (OKE, Enhanced cluster)',
        vm: 'OCI Compute instance pool (Flex shapes)',
      },
      controlPlane: 'OKE Enhanced cluster',
      ingress: {
        serverless: 'OCI API Gateway',
        container_paas: 'OCI Flexible Load Balancer',
        kubernetes: 'OCI Flexible Load Balancer (OCI Native Ingress)',
        vm: 'OCI Flexible Load Balancer',
      },
      database: 'OCI Database with PostgreSQL',
      cache: 'OCI Cache (Valkey/Redis)',
      objectStorage: 'OCI Object Storage',
      cdn: 'Cloudflare Pro (third-party CDN)',
      queue: 'OCI Queue',
      waf: 'OCI Web Application Firewall',
      nat: 'OCI NAT Gateway',
      logging: 'OCI Logging & Monitoring',
      secrets: 'OCI Vault',
      posture: 'OCI Cloud Guard + Security Zones',
      iac: 'Terraform / OpenTofu (OCI Resource Manager)',
      identity: 'OCI IAM with Identity Domains',
      patching: 'OS Management Hub',
    },
    thirdParty: { cdn: true },
    pricing: {
      computeNodeMonthly: 33.58, // E5.Flex 1 OCPU (2 vCPU) / 8 GB
      automaticComputeDiscount: 0,
      k8sControlPlaneMonthly: 73,
      containerVcpuHour: 0.015,
      containerGbHour: 0.002,
      functionPerMillionRequests: 0.2,
      functionPerGbSecond: 0.00001417,
      apiGatewayPerMillion: 3.0,
      loadBalancerMonthly: 15.5,
      loadBalancerPerGb: 0,
      dbSmallMonthly: 85,
      dbStoragePerGb: 0.07,
      cacheSmallMonthly: 50,
      objectStorageBaseMonthly: 0,
      objectStorageFreeGb: 10,
      objectStoragePerGb: 0.0255,
      cdnBaseMonthly: 25,
      cdnFreeGb: 0,
      cdnPerGb: 0,
      egressFreeGb: 10240,
      egressPerGb: 0.0085,
      queueBaseMonthly: 0,
      queuePerMillion: 0.4,
      wafBaseMonthly: 5,
      wafPerMillion: 0.6,
      natMonthly: 0,
      natPerGb: 0,
      logsFreeGb: 10,
      logsPerGb: 0.05,
      secretsMonthly: 0,
      postureBaseMonthly: 0,
      posturePerNodeMonthly: 0,
      backupPerGb: 0.0255,
    },
    support: {
      standard: { name: 'Oracle Cloud Support (included)', minMonthly: 0, percent: 0 },
      premium: { name: 'Oracle Cloud Support (included)', minMonthly: 0, percent: 0 },
    },
    commitment: { name: 'Annual Universal Credits (negotiated)', discount: 0 },
    regulatedRegionUplift: 0.2,
    regulatedRegionName: 'OCI US Government regions',
    security: {
      strengths: [
        'Cloud Guard, Security Zones and Vulnerability Scanning are included at no additional cost.',
        'Off-box network virtualisation isolates tenant traffic from the hypervisor layer.',
      ],
      tradeoffs: [
        {
          risk: 'Smaller third-party security ecosystem and community knowledge base.',
          mitigation: 'Budget for vendor-specific training and validate SIEM/CSPM integrations up front.',
        },
        {
          risk: 'No first-party CDN, so edge security depends on a third-party provider.',
          mitigation: 'Use Cloudflare or Akamai and lock the origin to accept CDN traffic only.',
        },
      ],
    },
  },

  digitalocean: {
    id: 'digitalocean',
    name: 'DigitalOcean',
    shortName: 'DigitalOcean',
    color: '#0069ff',
    tier: 'alternative',
    geographies: ['us', 'canada', 'eu', 'uk', 'apac'],
    multiAz: false,
    compliance: {
      hipaa: limited('BAA scope limited to selected products — verify current coverage before storing PHI.'),
      pci_dss: limited('Limited PCI scope — keep cardholder data with a PCI-compliant payment processor.'),
      soc2: full('SOC 2 Type II and SOC 3 reports available.'),
      iso27001: full('ISO 27001 certified.'),
      gdpr: full('DPA available; EU and UK regions.'),
      fedramp: none('No FedRAMP authorisation.'),
    },
    securityTooling: 62,
    paasIngress: { included: true, lbRequiredFor: [] },
    services: {
      compute: {
        serverless: 'DigitalOcean Functions',
        container_paas: 'DigitalOcean App Platform',
        kubernetes: 'DigitalOcean Kubernetes (DOKS, HA control plane)',
        vm: 'Droplets with autoscale pool',
      },
      controlPlane: 'DOKS high-availability control plane',
      ingress: {
        serverless: 'Functions web endpoints (built-in)',
        container_paas: 'App Platform built-in ingress (CDN + DDoS protection)',
        kubernetes: 'DigitalOcean Load Balancer',
        vm: 'DigitalOcean Load Balancer',
      },
      database: 'DigitalOcean Managed PostgreSQL',
      cache: 'DigitalOcean Managed Valkey',
      objectStorage: 'DigitalOcean Spaces',
      cdn: 'Spaces CDN',
      queue: 'Managed Valkey (streams) as job queue',
      waf: 'Cloudflare Pro WAF (third-party)',
      nat: 'Self-managed NAT Droplet',
      logging: 'Third-party log platform (e.g. Grafana Cloud, Better Stack)',
      secrets: 'Third-party secrets manager (e.g. Doppler, HashiCorp Vault)',
      posture: 'Third-party CSPM (optional)',
      iac: 'Terraform / OpenTofu',
      identity: 'DigitalOcean Teams with SSO',
      patching: 'unattended-upgrades / Ansible',
    },
    thirdParty: { waf: true, logging: true, secrets: true, posture: true },
    pricing: {
      computeNodeMonthly: 63, // General Purpose 2 vCPU / 8 GB
      automaticComputeDiscount: 0,
      k8sControlPlaneMonthly: 40,
      containerVcpuHour: 0.04,
      containerGbHour: 0.005,
      functionPerMillionRequests: 0,
      functionPerGbSecond: 0.0000185,
      apiGatewayPerMillion: 0,
      loadBalancerMonthly: 12,
      loadBalancerPerGb: 0,
      dbSmallMonthly: 95,
      dbStoragePerGb: 0.15,
      cacheSmallMonthly: 90,
      objectStorageBaseMonthly: 5,
      objectStorageFreeGb: 250,
      objectStoragePerGb: 0.02,
      cdnBaseMonthly: 0,
      cdnFreeGb: 0,
      cdnPerGb: 0.01,
      egressFreeGb: 2000,
      egressPerGb: 0.01,
      queueBaseMonthly: 15,
      queuePerMillion: 0,
      wafBaseMonthly: 25,
      wafPerMillion: 0,
      natMonthly: 12,
      natPerGb: 0,
      logsFreeGb: 0,
      logsPerGb: 0.5,
      secretsMonthly: 0,
      postureBaseMonthly: 0,
      posturePerNodeMonthly: 0,
      backupPerGb: 0,
    },
    support: {
      standard: { name: 'DigitalOcean Developer Support', minMonthly: 24, percent: 0 },
      premium: { name: 'DigitalOcean Standard Support', minMonthly: 99, percent: 0 },
    },
    commitment: { name: 'No reserved pricing (flat monthly rates)', discount: 0 },
    regulatedRegionUplift: 0,
    regulatedRegionName: 'n/a',
    security: {
      strengths: [
        'Small, simple service surface that is easy to audit and reason about.',
        'Cloud Firewalls, VPCs and DDoS protection included at no extra cost.',
      ],
      tradeoffs: [
        {
          risk: 'No native WAF, secrets manager or threat-detection service.',
          mitigation: 'Use Cloudflare WAF, an external secrets manager and a third-party CSPM/SIEM.',
        },
        {
          risk: 'Narrower compliance scope than the hyperscalers.',
          mitigation: 'Confirm product-level compliance scope; keep regulated data with compliant processors.',
        },
        {
          risk: 'Coarser IAM model (team-level roles) than hyperscaler IAM.',
          mitigation: 'Separate accounts/teams per environment and protect them with SSO and 2FA.',
        },
      ],
    },
  },
};

export function getProvider(id: ProviderId): ProviderProfile {
  return PROVIDERS[id];
}
