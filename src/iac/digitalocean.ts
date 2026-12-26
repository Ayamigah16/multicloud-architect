import type { IacContext } from './context';
import { str } from './hcl';
import type { GeneratedFiles } from './index';

const PG_SIZE = ['gd-2vcpu-8gb', 'gd-4vcpu-16gb', 'gd-8vcpu-32gb', 'gd-16vcpu-64gb'];
const VALKEY_SIZE = ['db-s-4vcpu-8gb', 'db-s-8vcpu-16gb'];

/** DigitalOcean: VPC, App Platform / DOKS / Droplet autoscale pools, Managed PostgreSQL & Valkey, Spaces + CDN. */
export function generateDigitalOcean(ctx: IacContext): GeneratedFiles {
  const f = ctx.flags;
  const pattern = ctx.option.pattern.id;
  const serverless = pattern === 'serverless';
  const k8s = pattern === 'kubernetes';
  const paas = pattern === 'container_paas';
  const vm = pattern === 'vm';
  const app = paas || serverless;
  // DigitalOcean has no managed queue; background jobs use Valkey streams (the cache cluster when present).
  const valkey = f.cache || f.queue;
  const dbFirewallRule = app
    ? `rule {
    type  = "app"
    value = digitalocean_app.main.id
  }`
    : k8s
      ? `rule {
    type  = "k8s"
    value = digitalocean_kubernetes_cluster.main.id
  }`
      : `rule {
    type  = "tag"
    value = digitalocean_tag.app.name
  }`;

  const files: Record<string, string> = {};

  files['versions.tf'] = `
terraform {
  required_version = ">= 1.6"
  required_providers {
    digitalocean = {
      source  = "digitalocean/digitalocean"
      version = "~> 2.0"
    }
  }
}
`;

  files['providers.tf'] = `
# The API token is read from the DIGITALOCEAN_TOKEN environment variable.
provider "digitalocean" {
  spaces_access_id  = var.spaces_access_id
  spaces_secret_key = var.spaces_secret_key
}
`;

  files['variables.tf'] = `
variable "project_name" {
  description = "Prefix for resource names."
  type        = string
  default     = ${str(ctx.name)}
}

variable "region" {
  description = "DigitalOcean region."
  type        = string
  default     = ${str(ctx.region)}
}
${f.dr ? `
variable "dr_region" {
  description = "Region for the database read replica."
  type        = string
  default     = ${str(ctx.drRegion)}
}
` : ''}
variable "spaces_access_id" {
  description = "Spaces access key ID (for the object storage bucket)."
  type        = string
  sensitive   = true
}

variable "spaces_secret_key" {
  description = "Spaces secret key."
  type        = string
  sensitive   = true
}
${paas ? `
variable "image_registry_type" {
  description = "DOCR, DOCKER_HUB or GHCR."
  type        = string
  default     = "DOCKER_HUB"
}

variable "image_registry" {
  description = "Registry namespace (ignored for DOCR)."
  type        = string
  default     = "library"
}

variable "image_repository" {
  description = "Image repository."
  type        = string
  default     = "nginx"
}

variable "image_tag" {
  description = "Image tag."
  type        = string
  default     = "stable-alpine"
}

variable "min_instances" {
  description = "Minimum App Platform instances (1 vCPU / 2 GiB dedicated)."
  type        = number
  default     = ${ctx.compute.min}
}

variable "max_instances" {
  description = "Maximum App Platform instances."
  type        = number
  default     = ${Math.max(ctx.compute.max, ctx.compute.min + 1)}
}
` : ''}${serverless ? `
variable "function_repo" {
  description = "GitHub repository (owner/name) containing the functions project."
  type        = string
}

variable "function_branch" {
  description = "Branch to deploy."
  type        = string
  default     = "main"
}
` : ''}${vm || k8s ? `
variable "droplet_size" {
  description = "Size for ${k8s ? 'worker nodes' : 'application droplets'} (2 vCPU / 8 GiB general purpose)."
  type        = string
  default     = "g-2vcpu-8gb"
}

variable "min_size" {
  description = "Minimum ${k8s ? 'nodes' : 'droplets'}."
  type        = number
  default     = ${ctx.compute.min}
}

variable "max_size" {
  description = "Maximum ${k8s ? 'nodes' : 'droplets'}."
  type        = number
  default     = ${Math.max(ctx.compute.max, ctx.compute.min + 1)}
}
` : ''}${vm ? `
variable "ssh_key_ids" {
  description = "IDs or fingerprints of SSH keys already added to the DigitalOcean account."
  type        = list(string)
}

variable "certificate_name" {
  description = "Name of a DigitalOcean certificate (Let's Encrypt or uploaded) for the load balancer."
  type        = string
}
` : ''}
variable "db_size" {
  description = "Managed PostgreSQL node size (${ctx.option.sizing.db.label})."
  type        = string
  default     = ${str(PG_SIZE[ctx.db.tier]!)}
}
${valkey ? `
variable "valkey_size" {
  description = "Managed Valkey node size."
  type        = string
  default     = ${str(f.cache ? VALKEY_SIZE[ctx.cacheSize - 1]! : 'db-s-1vcpu-2gb')}
}
` : ''}
variable "alert_email" {
  description = "Email address for alerts (leave empty to skip)."
  type        = string
  default     = ""
}
`;

  files['main.tf'] = `
locals {
  name = var.project_name
  # App Platform uses region groups ("nyc") rather than datacenter slugs ("nyc3").
  app_region = replace(var.region, "/[0-9]+$/", "")
}

resource "digitalocean_project" "main" {
  name        = local.name
  description = ${str(`${ctx.req.project.name} for ${ctx.req.project.client}`)}
  purpose     = "Web Application"
  environment = "Production"
}
${vm ? `
resource "digitalocean_tag" "app" {
  name = "\${local.name}-app"
}
` : ''}`;

  files['network.tf'] = `
resource "digitalocean_vpc" "main" {
  name     = "\${local.name}-vpc"
  region   = var.region
  ip_range = "10.40.0.0/20"
}
${vm ? `
# Droplets accept traffic only from the load balancer; there is no public SSH.
resource "digitalocean_firewall" "app" {
  name = "\${local.name}-app"
  tags = [digitalocean_tag.app.name]

  inbound_rule {
    protocol                  = "tcp"
    port_range                = "80"
    source_load_balancer_uids = [digitalocean_loadbalancer.main.id]
  }

  outbound_rule {
    protocol              = "tcp"
    port_range            = "1-65535"
    destination_addresses = ["0.0.0.0/0", "::/0"]
  }

  outbound_rule {
    protocol              = "udp"
    port_range            = "53"
    destination_addresses = ["0.0.0.0/0", "::/0"]
  }
}
` : ''}`;

  // ---------------------------------------------------------------- compute
  const appEnv: [string, string, string][] = [
    ['DATABASE_URL', '${db.DATABASE_URL}', 'SECRET'],
    ['ASSETS_BUCKET', '', 'GENERAL'],
    ...(valkey ? ([['VALKEY_URL', '', 'SECRET']] as [string, string, string][]) : []),
  ];
  const envBlocks = (indent: string) =>
    appEnv
      .map(([key, value, type]) => {
        const v = key === 'ASSETS_BUCKET' ? 'digitalocean_spaces_bucket.assets.name' : key === 'VALKEY_URL' ? 'digitalocean_database_cluster.valkey.private_uri' : str(value);
        return `
${indent}env {
${indent}  key   = ${str(key)}
${indent}  value = ${v}
${indent}  type  = ${str(type)}
${indent}  scope = "RUN_TIME"
${indent}}
`;
      })
      .join('');

  let compute = '';
  if (app) {
    compute = `
resource "digitalocean_app" "main" {
  project_id = digitalocean_project.main.id

  spec {
    name   = local.name
    region = local.app_region

    vpc {
      id = digitalocean_vpc.main.id
    }

    alert {
      rule = "DEPLOYMENT_FAILED"
    }

    alert {
      rule = "DOMAIN_FAILED"
    }
${paas ? `
    service {
      name               = "app"
      instance_size_slug = "apps-d-1vcpu-2gb"
      http_port          = 80

      image {
        registry_type = var.image_registry_type
        registry      = var.image_registry
        repository    = var.image_repository
        tag           = var.image_tag
      }

      autoscaling {
        min_instance_count = var.min_instances
        max_instance_count = var.max_instances

        metrics {
          cpu {
            percent = 70
          }
        }
      }

      health_check {
        http_path = "/"
      }
${envBlocks('      ')}    }
` : `
    function {
      name       = "api"
      source_dir = "/"

      github {
        repo           = var.function_repo
        branch         = var.function_branch
        deploy_on_push = true
      }
${envBlocks('      ')}    }
`}
    ingress {
      rule {
        component {
          name = ${paas ? '"app"' : '"api"'}
        }

        match {
          path {
            prefix = "/"
          }
        }
      }
    }

    database {
      name         = "db"
      engine       = "PG"
      cluster_name = digitalocean_database_cluster.postgres.name
      db_name      = digitalocean_database_db.app.name
      production   = true
    }
  }
}
`;
  } else if (vm) {
    compute = `
resource "digitalocean_droplet_autoscale" "app" {
  name = "\${local.name}-app"

  config {
    min_instances          = var.min_size
    max_instances          = var.max_size
    target_cpu_utilization = 0.6
    cooldown_minutes       = 5
  }

  droplet_template {
    size               = var.droplet_size
    region             = var.region
    image              = "ubuntu-24-04-x64"
    ssh_keys           = var.ssh_key_ids
    vpc_uuid           = digitalocean_vpc.main.id
    tags               = [digitalocean_tag.app.name]
    project_id         = digitalocean_project.main.id
    with_droplet_agent = true
    ipv6               = false
    user_data          = file("\${path.module}/scripts/cloud-init.yaml")
  }
}

resource "digitalocean_loadbalancer" "main" {
  name                   = "\${local.name}-lb"
  region                 = var.region
  vpc_uuid               = digitalocean_vpc.main.id
  droplet_tag            = digitalocean_tag.app.name
  size_unit              = ${Math.max(1, Math.ceil(ctx.req.scale.peakRps / 1000))}
  redirect_http_to_https = true

  forwarding_rule {
    entry_port       = 443
    entry_protocol   = "https"
    target_port      = 80
    target_protocol  = "http"
    certificate_name = var.certificate_name
  }

  forwarding_rule {
    entry_port      = 80
    entry_protocol  = "http"
    target_port     = 80
    target_protocol = "http"
  }

  healthcheck {
    port     = 80
    protocol = "http"
    path     = "/"
  }
}
`;
    files['scripts/cloud-init.yaml'] = `#cloud-config
# Placeholder bootstrap: replace with your application install (or use a custom snapshot).
package_update: true
packages:
  - nginx
runcmd:
  - systemctl enable --now nginx
`;
  } else {
    compute = `
data "digitalocean_kubernetes_versions" "current" {}

resource "digitalocean_kubernetes_cluster" "main" {
  name          = "\${local.name}-doks"
  region        = var.region
  version       = data.digitalocean_kubernetes_versions.current.latest_version
  vpc_uuid      = digitalocean_vpc.main.id
  ha            = ${f.ha}
  auto_upgrade  = true
  surge_upgrade = true

  node_pool {
    name       = "general"
    size       = var.droplet_size
    auto_scale = true
    min_nodes  = var.min_size
    max_nodes  = var.max_size
  }

  maintenance_policy {
    day        = "sunday"
    start_time = "04:00"
  }
}

resource "digitalocean_project_resources" "cluster" {
  project   = digitalocean_project.main.id
  resources = [digitalocean_kubernetes_cluster.main.urn]
}
`;
  }
  files['compute.tf'] = compute;

  // ---------------------------------------------------------------- data
  files['data.tf'] = `
resource "digitalocean_database_cluster" "postgres" {
  name                 = "\${local.name}-pg"
  engine               = "pg"
  version              = "17"
  size                 = var.db_size
  node_count           = ${f.dbHa ? 2 : 1}
  region               = var.region
  private_network_uuid = digitalocean_vpc.main.id
  project_id           = digitalocean_project.main.id
}

resource "digitalocean_database_db" "app" {
  cluster_id = digitalocean_database_cluster.postgres.id
  name       = "app"
}

# Only the application can reach the database.
resource "digitalocean_database_firewall" "postgres" {
  cluster_id = digitalocean_database_cluster.postgres.id

  ${dbFirewallRule}
}
${valkey ? `
resource "digitalocean_database_cluster" "valkey" {
  name                 = "\${local.name}-valkey"
  engine               = "valkey"
  version              = "8"
  size                 = var.valkey_size
  node_count           = ${f.cacheHa ? 2 : 1}
  region               = var.region
  private_network_uuid = digitalocean_vpc.main.id
  project_id           = digitalocean_project.main.id
}

resource "digitalocean_database_firewall" "valkey" {
  cluster_id = digitalocean_database_cluster.valkey.id

  ${dbFirewallRule}
}
` : ''}
resource "digitalocean_spaces_bucket" "assets" {
  name   = "\${local.name}-assets"
  region = var.region
  acl    = "private"

  versioning {
    enabled = true
  }
}

resource "digitalocean_project_resources" "assets" {
  project   = digitalocean_project.main.id
  resources = [digitalocean_spaces_bucket.assets.urn]
}
`;

  if (f.cdn) {
    files['edge.tf'] = `
# Spaces CDN serves static assets from the edge.
resource "digitalocean_cdn" "assets" {
  origin = digitalocean_spaces_bucket.assets.bucket_domain_name
  ttl    = 3600
}
`;
  }

  // ---------------------------------------------------------------- observability
  files['observability.tf'] = vm || k8s
    ? `
resource "digitalocean_monitor_alert" "cpu" {
  count       = var.alert_email == "" ? 0 : 1
  description = "\${local.name} ${k8s ? 'node' : 'droplet'} CPU above 80%"
  type        = "v1/insights/droplet/cpu"
  compare     = "GreaterThan"
  value       = 80
  window      = "10m"
  enabled     = true
  ${vm ? 'tags        = [digitalocean_tag.app.name]' : 'entities    = digitalocean_kubernetes_cluster.main.node_pool[0].nodes[*].droplet_id'}

  alerts {
    email = [var.alert_email]
  }
}
`
    : '';

  // ---------------------------------------------------------------- DR
  if (f.dr) {
    files['dr.tf'] = `
# Warm standby: a read replica of the database in another region, promotable during failover.
resource "digitalocean_vpc" "dr" {
  name     = "\${local.name}-vpc-dr"
  region   = var.dr_region
  ip_range = "10.41.0.0/20"
}

resource "digitalocean_database_replica" "postgres" {
  cluster_id           = digitalocean_database_cluster.postgres.id
  name                 = "\${local.name}-pg-replica"
  region               = var.dr_region
  size                 = var.db_size
  private_network_uuid = digitalocean_vpc.dr.id
}
`;
  }

  // ---------------------------------------------------------------- outputs
  const outputs: [string, string, string][] = [];
  if (app) outputs.push(['app_url', 'digitalocean_app.main.live_url', 'App Platform URL (add a custom domain in the app spec).']);
  if (vm) outputs.push(['load_balancer_ip', 'digitalocean_loadbalancer.main.ip', 'Point your DNS record here.']);
  if (k8s) outputs.push(['cluster_name', 'digitalocean_kubernetes_cluster.main.name', 'DOKS cluster (doctl kubernetes cluster kubeconfig save ...).']);
  outputs.push(['database_private_host', 'digitalocean_database_cluster.postgres.private_host', 'PostgreSQL private hostname.']);
  if (valkey) outputs.push(['valkey_private_host', 'digitalocean_database_cluster.valkey.private_host', 'Valkey private hostname.']);
  outputs.push(['assets_bucket', 'digitalocean_spaces_bucket.assets.name', 'Spaces bucket for documents, media and static assets.']);
  if (f.cdn) outputs.push(['cdn_endpoint', 'digitalocean_cdn.assets.endpoint', 'CDN endpoint for static assets.']);
  files['outputs.tf'] = outputs
    .map(([n, v, d]) => `output "${n}" {\n  description = ${str(d)}\n  value       = ${v}\n}\n`)
    .join('\n');

  files['terraform.tfvars.example'] = [
    '# export DIGITALOCEAN_TOKEN=... before running terraform',
    `region = ${str(ctx.region)}`,
    'spaces_access_id = "DO00..."',
    'spaces_secret_key = "..."',
    vm ? 'ssh_key_ids = ["00:11:22:..."]' : '',
    vm ? 'certificate_name = "app-example-com"' : '',
    serverless ? 'function_repo = "your-org/your-functions"' : '',
    paas ? 'image_registry_type = "DOCR"\nimage_repository = "app"\nimage_tag = "1.0.0"' : '',
    'alert_email = "ops@example.com"',
  ]
    .filter(Boolean)
    .join('\n')
    .concat('\n');

  const mapping = [
    { component: 'Networking', resources: `VPC${vm ? ', Cloud Firewall (load balancer → droplets only)' : ''}` },
    {
      component: 'Compute',
      resources: paas
        ? `App Platform service (dedicated 1 vCPU / 2 GiB, CPU autoscaling ${ctx.compute.min}–${Math.max(ctx.compute.max, ctx.compute.min + 1)}), VPC-attached`
        : vm
          ? `Droplet autoscale pool (Ubuntu 24.04, ${ctx.compute.min}–${Math.max(ctx.compute.max, ctx.compute.min + 1)})`
          : k8s
            ? `DOKS cluster${f.ha ? ' (HA control plane)' : ''} with autoscaling node pool, surge upgrades`
            : 'App Platform functions component deployed from GitHub',
    },
    ...(vm ? [{ component: 'Ingress', resources: 'Load balancer with HTTPS termination and HTTP→HTTPS redirect' }] : []),
    ...(app ? [{ component: 'Ingress', resources: 'App Platform managed ingress (TLS, DDoS protection)' }] : []),
    { component: 'Database', resources: `Managed PostgreSQL 17 (${f.dbHa ? 'primary + standby' : 'single node'}), private networking, trusted sources` },
    ...(valkey ? [{ component: f.cache ? 'Cache' : 'Queue', resources: `Managed Valkey${f.queue ? ' (also used as the job queue via streams)' : ''}` }] : []),
    { component: 'Object storage', resources: 'Spaces bucket (private, versioned)' },
    ...(f.cdn ? [{ component: 'CDN', resources: 'Spaces CDN for static assets' }] : []),
    { component: 'Operations', resources: app ? 'App Platform deployment and domain alerts' : 'Monitoring CPU alert' },
    ...(f.dr ? [{ component: 'Disaster recovery', resources: `PostgreSQL read replica in ${ctx.drRegion}` }] : []),
  ];

  const notes: string[] = [];
  if (f.waf) notes.push('DigitalOcean has no native WAF; the proposal uses Cloudflare (third-party) in front of the application, configured outside this project.');
  notes.push('DigitalOcean has no native secrets manager: App Platform encrypts SECRET environment variables; for other workloads use an external secrets manager (e.g. Doppler or HashiCorp Vault).');
  if (f.queue) notes.push('There is no managed queue service; background jobs use Valkey streams on the managed Valkey cluster.');
  if (k8s) notes.push('Kubernetes Services of type LoadBalancer provision DigitalOcean load balancers; set the certificate with the `service.beta.kubernetes.io/do-loadbalancer-certificate-id` annotation.');
  if (f.regulated) notes.push('The proposal flags DigitalOcean’s HIPAA / PCI scope as limited — confirm product-level coverage with DigitalOcean before storing regulated data.');
  notes.push('Logs: forward application and database logs to a third-party platform (e.g. Grafana Cloud, Better Stack) for retention and search.');

  return {
    files,
    prerequisites: ['`export DIGITALOCEAN_TOKEN=...` with a read/write API token', 'Spaces access keys for the object storage bucket'],
    requiredInputs: [
      { name: 'spaces_access_id', description: 'Spaces access key ID' },
      { name: 'spaces_secret_key', description: 'Spaces secret key' },
      ...(vm
        ? [
            { name: 'ssh_key_ids', description: 'SSH key IDs or fingerprints in the account' },
            { name: 'certificate_name', description: 'DigitalOcean certificate for the load balancer' },
          ]
        : []),
      ...(serverless ? [{ name: 'function_repo', description: 'GitHub repository containing the functions project' }] : []),
    ],
    mapping,
    notes,
  };
}
