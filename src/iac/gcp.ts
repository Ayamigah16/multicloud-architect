import type { IacContext } from './context';
import { str, strMap } from './hcl';
import type { GeneratedFiles } from './index';

const SQL_TIER = ['db-custom-2-8192', 'db-custom-4-16384', 'db-custom-8-32768', 'db-custom-16-65536'];

/** Google Cloud: VPC with private service access, pattern-specific compute, Cloud SQL, Memorystore, GCS, Pub/Sub, LB + Cloud Armor. */
export function generateGcp(ctx: IacContext): GeneratedFiles {
  const f = ctx.flags;
  const pattern = ctx.option.pattern.id;
  const serverless = pattern === 'serverless';
  const k8s = pattern === 'kubernetes';
  const paas = pattern === 'container_paas';
  const vm = pattern === 'vm';
  // A global external Application LB carries Cloud CDN and Cloud Armor. VMs always sit behind it;
  // Cloud Run and functions only need it for CDN/WAF. GKE gets its LB from the Gateway API.
  const lb = vm || ((paas || serverless) && (f.cdn || f.waf));
  const apiGateway = serverless && !lb;
  const kms = f.regulated;
  const kmsKey = kms ? 'google_kms_crypto_key.main.id' : 'null';
  const regionalSql = f.dbHa;
  const labels = Object.fromEntries(Object.entries(ctx.tags).map(([k, v]) => [k.replace(/[^a-z0-9_-]/g, '_'), v]));

  const apis = [
    'compute.googleapis.com',
    'servicenetworking.googleapis.com',
    'sqladmin.googleapis.com',
    'secretmanager.googleapis.com',
    'monitoring.googleapis.com',
    'logging.googleapis.com',
    ...(f.cache ? ['redis.googleapis.com'] : []),
    ...(f.queue ? ['pubsub.googleapis.com'] : []),
    ...(kms ? ['cloudkms.googleapis.com'] : []),
    ...(paas ? ['run.googleapis.com'] : []),
    ...(k8s ? ['container.googleapis.com'] : []),
    ...(serverless ? ['cloudfunctions.googleapis.com', 'run.googleapis.com', 'cloudbuild.googleapis.com', 'artifactregistry.googleapis.com'] : []),
    ...(apiGateway ? ['apigateway.googleapis.com', 'servicemanagement.googleapis.com', 'servicecontrol.googleapis.com'] : []),
  ];

  const files: Record<string, string> = {};

  files['versions.tf'] = `
terraform {
  required_version = ">= 1.6"
  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 8.0"
    }
${apiGateway ? `    google-beta = {
      source  = "hashicorp/google-beta"
      version = "~> 8.0"
    }
` : ''}    random = {
      source  = "hashicorp/random"
      version = "~> 3.6"
    }
${serverless ? `    archive = {
      source  = "hashicorp/archive"
      version = "~> 2.7"
    }
` : ''}  }
}
`;

  files['providers.tf'] = `
provider "google" {
  project        = var.project_id
  region         = var.region
  default_labels = local.labels
}
${apiGateway ? `
# API Gateway resources are only available in the beta provider.
provider "google-beta" {
  project        = var.project_id
  region         = var.region
  default_labels = local.labels
}
` : ''}`;

  files['variables.tf'] = `
variable "project_id" {
  description = "Google Cloud project to deploy into."
  type        = string
}

variable "project_name" {
  description = "Prefix for resource names."
  type        = string
  default     = ${str(ctx.name)}
}

variable "region" {
  description = "Primary region."
  type        = string
  default     = ${str(ctx.region)}
}
${f.dr ? `
variable "dr_region" {
  description = "Region for the cross-region database replica."
  type        = string
  default     = ${str(ctx.drRegion)}
}
` : ''}
variable "subnet_cidr" {
  description = "Primary range of the application subnet."
  type        = string
  default     = "10.40.0.0/20"
}
${lb ? `
variable "domain_name" {
  description = "Public hostname served by the load balancer; a Google-managed certificate is issued for it."
  type        = string
}
` : ''}${paas ? `
variable "container_image" {
  description = "Application container image."
  type        = string
  default     = "us-docker.pkg.dev/cloudrun/container/hello"
}

variable "min_instances" {
  description = "Minimum Cloud Run instances (1 vCPU / 2 GiB each)."
  type        = number
  default     = ${ctx.compute.min}
}

variable "max_instances" {
  description = "Maximum Cloud Run instances."
  type        = number
  default     = ${ctx.compute.max}
}
` : ''}${vm || k8s ? `
variable "machine_type" {
  description = "Machine type for ${k8s ? 'GKE nodes' : 'application servers'} (2 vCPU / 8 GiB per the proposal)."
  type        = string
  default     = "n2-standard-2"
}

variable "min_size" {
  description = "Minimum ${k8s ? 'nodes' : 'instances'}${k8s ? ' across the cluster' : ''}."
  type        = number
  default     = ${ctx.compute.min}
}

variable "max_size" {
  description = "Maximum ${k8s ? 'nodes' : 'instances'}${k8s ? ' across the cluster' : ''}."
  type        = number
  default     = ${ctx.compute.max}
}
` : ''}${k8s ? `
variable "master_authorized_cidrs" {
  description = "CIDRs allowed to reach the GKE control plane."
  type        = list(string)
  default     = ["0.0.0.0/0"]
}
` : ''}
variable "db_tier" {
  description = "Cloud SQL machine tier (${ctx.option.sizing.db.label})."
  type        = string
  default     = ${str(SQL_TIER[ctx.db.tier]!)}
}

variable "db_disk_size_gb" {
  description = "Initial database disk size."
  type        = number
  default     = ${ctx.db.storageGb}
}
${f.cache ? `
variable "cache_memory_gb" {
  description = "Memorystore capacity."
  type        = number
  default     = ${6 * ctx.cacheSize}
}
` : ''}
variable "log_retention_days" {
  description = "Retention for the _Default log bucket."
  type        = number
  default     = ${ctx.logRetentionDays}
}

variable "alert_email" {
  description = "Email address for alerts (leave empty to skip)."
  type        = string
  default     = ""
}
`;

  files['main.tf'] = `
locals {
  name   = var.project_name
  labels = ${strMap(labels)}
}

data "google_project" "current" {}

resource "google_project_service" "apis" {
  for_each           = toset(${JSON.stringify(apis).replace(/","/g, '", "')})
  service            = each.value
  disable_on_destroy = false
}
`;

  // ---------------------------------------------------------------- network
  files['network.tf'] = `
resource "google_compute_network" "main" {
  name                    = "\${local.name}-vpc"
  auto_create_subnetworks = false
  routing_mode            = "REGIONAL"

  depends_on = [google_project_service.apis]
}

resource "google_compute_subnetwork" "app" {
  name                     = "\${local.name}-app"
  network                  = google_compute_network.main.id
  region                   = var.region
  ip_cidr_range            = var.subnet_cidr
  private_ip_google_access = true
${k8s ? `
  secondary_ip_range {
    range_name    = "pods"
    ip_cidr_range = "10.48.0.0/14"
  }

  secondary_ip_range {
    range_name    = "services"
    ip_cidr_range = "10.52.0.0/20"
  }
` : ''}${f.regulated ? `
  log_config {
    aggregation_interval = "INTERVAL_5_SEC"
    flow_sampling        = 0.5
    metadata             = "INCLUDE_ALL_METADATA"
  }
` : ''}}

# Private Service Access: Cloud SQL${f.cache ? ' and Memorystore' : ''} get private IPs inside the VPC.
resource "google_compute_global_address" "private_services" {
  name          = "\${local.name}-private-services"
  purpose       = "VPC_PEERING"
  address_type  = "INTERNAL"
  prefix_length = 20
  network       = google_compute_network.main.id
}

resource "google_service_networking_connection" "private_services" {
  network                 = google_compute_network.main.id
  service                 = "servicenetworking.googleapis.com"
  reserved_peering_ranges = [google_compute_global_address.private_services.name]
}
${f.nat ? `
resource "google_compute_router" "main" {
  name    = "\${local.name}-router"
  network = google_compute_network.main.id
  region  = var.region
}

resource "google_compute_router_nat" "main" {
  name                               = "\${local.name}-nat"
  router                             = google_compute_router.main.name
  region                             = var.region
  nat_ip_allocate_option             = "AUTO_ONLY"
  source_subnetwork_ip_ranges_to_nat = "ALL_SUBNETWORKS_ALL_IP_RANGES"

  log_config {
    enable = true
    filter = "ERRORS_ONLY"
  }
}
` : ''}${vm ? `
# Google front ends and health checkers reach instances only on the app port.
resource "google_compute_firewall" "lb_to_app" {
  name          = "\${local.name}-allow-lb"
  network       = google_compute_network.main.id
  direction     = "INGRESS"
  source_ranges = ["130.211.0.0/22", "35.191.0.0/16"]
  target_tags   = ["app"]

  allow {
    protocol = "tcp"
    ports    = ["80"]
  }
}

# Administrative SSH only through Identity-Aware Proxy (no public IPs on instances).
resource "google_compute_firewall" "iap_ssh" {
  name          = "\${local.name}-allow-iap-ssh"
  network       = google_compute_network.main.id
  direction     = "INGRESS"
  source_ranges = ["35.235.240.0/20"]
  target_tags   = ["app"]

  allow {
    protocol = "tcp"
    ports    = ["22"]
  }
}
` : ''}`;

  // ---------------------------------------------------------------- compute
  const appEnv: [string, string][] = [
    ['DB_HOST', 'google_sql_database_instance.main.private_ip_address'],
    ['DB_NAME', 'google_sql_database.app.name'],
    ['DB_USER', 'google_sql_user.app.name'],
    ['ASSETS_BUCKET', 'google_storage_bucket.assets.name'],
    ...(f.cache ? ([['CACHE_HOST', 'google_redis_instance.main.host']] as [string, string][]) : []),
    ...(f.queue ? ([['JOBS_TOPIC', 'google_pubsub_topic.jobs.id']] as [string, string][]) : []),
  ];
  const appSa = `
resource "google_service_account" "app" {
  account_id   = "\${substr(local.name, 0, 20)}-app"
  display_name = "\${local.name} application"
}

# Least-privilege data access for the application identity.
resource "google_project_iam_member" "app" {
  for_each = toset(["roles/cloudsql.client", "roles/logging.logWriter", "roles/monitoring.metricWriter"${f.queue ? ', "roles/pubsub.publisher", "roles/pubsub.subscriber"' : ''}])
  project  = var.project_id
  role     = each.value
  member   = "serviceAccount:\${google_service_account.app.email}"
}

resource "google_storage_bucket_iam_member" "app_assets" {
  bucket = google_storage_bucket.assets.name
  role   = "roles/storage.objectUser"
  member = "serviceAccount:\${google_service_account.app.email}"
}

resource "google_secret_manager_secret_iam_member" "app_db_password" {
  secret_id = google_secret_manager_secret.db_password.id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:\${google_service_account.app.email}"
}
`;

  let compute = '';
  if (paas) {
    compute = `${appSa}
resource "google_cloud_run_v2_service" "app" {
  name     = "\${local.name}-app"
  location = var.region
  ingress  = ${lb ? '"INGRESS_TRAFFIC_INTERNAL_LOAD_BALANCER"' : '"INGRESS_TRAFFIC_ALL"'}

  template {
    service_account = google_service_account.app.email
    encryption_key  = ${kmsKey}

    scaling {
      min_instance_count = var.min_instances
      max_instance_count = var.max_instances
    }

    # Direct VPC egress reaches Cloud SQL${f.cache ? ' and Memorystore' : ''} on private IPs without a connector.
    vpc_access {
      egress = "PRIVATE_RANGES_ONLY"

      network_interfaces {
        network    = google_compute_network.main.id
        subnetwork = google_compute_subnetwork.app.id
      }
    }

    containers {
      image = var.container_image

      ports {
        container_port = 8080
      }

      resources {
        cpu_idle = true
        limits = {
          cpu    = "1"
          memory = "2Gi"
        }
      }
${appEnv
  .map(
    ([k, v]) => `
      env {
        name  = ${str(k)}
        value = ${v}
      }
`,
  )
  .join('')}
      env {
        name = "DB_PASSWORD"

        value_source {
          secret_key_ref {
            secret  = google_secret_manager_secret.db_password.secret_id
            version = "latest"
          }
        }
      }
    }
  }

  depends_on = [google_secret_manager_secret_iam_member.app_db_password]
}

# Requests are authenticated by the application; ${lb ? 'ingress is restricted to the load balancer' : 'the service is publicly reachable'}.
resource "google_cloud_run_v2_service_iam_member" "public" {
  name     = google_cloud_run_v2_service.app.name
  location = google_cloud_run_v2_service.app.location
  role     = "roles/run.invoker"
  member   = "allUsers"
}
`;
  } else if (vm) {
    compute = `${appSa}
resource "google_compute_instance_template" "app" {
  name_prefix  = "\${local.name}-"
  machine_type = var.machine_type
  tags         = ["app"]

  disk {
    source_image = "debian-cloud/debian-12"
    boot         = true
    auto_delete  = true
    disk_size_gb = 30
    disk_type    = "pd-balanced"
${kms ? `
    disk_encryption_key {
      kms_key_self_link = google_kms_crypto_key.main.id
    }
` : ''}  }

  network_interface {
    subnetwork = google_compute_subnetwork.app.id
  }

  service_account {
    email  = google_service_account.app.email
    scopes = ["cloud-platform"]
  }

  shielded_instance_config {
    enable_secure_boot          = true
    enable_vtpm                 = true
    enable_integrity_monitoring = true
  }

  metadata = {
    enable-oslogin = "TRUE"
  }

  metadata_startup_script = file("\${path.module}/scripts/startup.sh")

  lifecycle {
    create_before_destroy = true
  }
}

resource "google_compute_health_check" "app" {
  name                = "\${local.name}-http"
  check_interval_sec  = 10
  timeout_sec         = 5
  healthy_threshold   = 2
  unhealthy_threshold = 3

  http_health_check {
    port         = 80
    request_path = "/"
  }
}

resource "google_compute_region_instance_group_manager" "app" {
  name               = "\${local.name}-mig"
  base_instance_name = "\${local.name}-app"
  region             = var.region

  version {
    instance_template = google_compute_instance_template.app.id
  }

  named_port {
    name = "http"
    port = 80
  }

  auto_healing_policies {
    health_check      = google_compute_health_check.app.id
    initial_delay_sec = 120
  }

  update_policy {
    type                  = "PROACTIVE"
    minimal_action        = "REPLACE"
    max_surge_fixed       = 3
    max_unavailable_fixed = 0
  }
}

resource "google_compute_region_autoscaler" "app" {
  name   = "\${local.name}-autoscaler"
  region = var.region
  target = google_compute_region_instance_group_manager.app.id

  autoscaling_policy {
    min_replicas    = var.min_size
    max_replicas    = var.max_size
    cooldown_period = 90

    cpu_utilization {
      target = 0.6
    }
  }
}
`;
    files['scripts/startup.sh'] = `#!/bin/bash
# Placeholder startup script: replace with your application install (or use a custom image).
set -euo pipefail
apt-get update
apt-get install -y nginx
systemctl enable --now nginx
`;
  } else if (k8s) {
    compute = `
resource "google_service_account" "nodes" {
  account_id   = "\${substr(local.name, 0, 20)}-gke"
  display_name = "\${local.name} GKE nodes"
}

resource "google_project_iam_member" "nodes" {
  for_each = toset(["roles/logging.logWriter", "roles/monitoring.metricWriter", "roles/monitoring.viewer", "roles/artifactregistry.reader"])
  project  = var.project_id
  role     = each.value
  member   = "serviceAccount:\${google_service_account.nodes.email}"
}

resource "google_container_cluster" "main" {
  name              = "\${local.name}-gke"
  location          = ${f.ha ? 'var.region' : '"${var.region}-a"'}
  network           = google_compute_network.main.id
  subnetwork        = google_compute_subnetwork.app.id
  datapath_provider = "ADVANCED_DATAPATH"

  # No default node pool: nodes are managed by google_container_node_pool below.

  release_channel {
    channel = "REGULAR"
  }

  ip_allocation_policy {
    cluster_secondary_range_name  = "pods"
    services_secondary_range_name = "services"
  }

  private_cluster_config {
    enable_private_nodes    = true
    enable_private_endpoint = false
  }

  master_authorized_networks_config {
    dynamic "cidr_blocks" {
      for_each = var.master_authorized_cidrs
      content {
        cidr_block = cidr_blocks.value
      }
    }
  }

  workload_identity_config {
    workload_pool = "\${var.project_id}.svc.id.goog"
  }

  gateway_api_config {
    channel = "CHANNEL_STANDARD"
  }

  secret_manager_config {
    enabled = true
  }
${kms ? `
  database_encryption {
    state    = "ENCRYPTED"
    key_name = google_kms_crypto_key.main.id
  }
` : ''}
  depends_on = [google_project_service.apis]
}

resource "google_container_node_pool" "general" {
  name     = "general"
  cluster  = google_container_cluster.main.id
  location = google_container_cluster.main.location

  autoscaling {
    total_min_node_count = var.min_size
    total_max_node_count = var.max_size
  }

  management {
    auto_repair  = true
    auto_upgrade = true
  }

  node_config {
    machine_type    = var.machine_type
    service_account = google_service_account.nodes.email
    oauth_scopes    = ["https://www.googleapis.com/auth/cloud-platform"]

    shielded_instance_config {
      enable_secure_boot          = true
      enable_integrity_monitoring = true
    }

    workload_metadata_config {
      mode = "GKE_METADATA"
    }
  }
}

# Application identity, bound to Kubernetes service account app/app through Workload Identity.
${appSa.trim()}

resource "google_service_account_iam_member" "app_workload_identity" {
  service_account_id = google_service_account.app.name
  role               = "roles/iam.workloadIdentityUser"
  member             = "serviceAccount:\${var.project_id}.svc.id.goog[app/app]"
}

# Static IP for the Gateway API load balancer (reference it from your Gateway manifest).
resource "google_compute_global_address" "gateway" {
  name = "\${local.name}-gateway"
}
`;
  } else {
    compute = `${appSa}
resource "google_storage_bucket" "function_source" {
  name                        = "\${local.name}-fn-src-\${var.project_id}"
  location                    = var.region
  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"
}

data "archive_file" "function" {
  type        = "zip"
  source_dir  = "\${path.module}/src"
  output_path = "\${path.module}/build/function.zip"
}

resource "google_storage_bucket_object" "function" {
  name   = "function-\${data.archive_file.function.output_md5}.zip"
  bucket = google_storage_bucket.function_source.name
  source = data.archive_file.function.output_path
}

resource "google_cloudfunctions2_function" "api" {
  name         = "\${local.name}-api"
  location     = var.region
  kms_key_name = ${kmsKey}

  build_config {
    runtime     = "nodejs22"
    entry_point = "handler"

    source {
      storage_source {
        bucket = google_storage_bucket.function_source.name
        object = google_storage_bucket_object.function.name
      }
    }
  }

  service_config {
    available_memory      = "512Mi"
    timeout_seconds       = 15
    min_instance_count    = ${f.ha ? 1 : 0}
    max_instance_count    = ${Math.max(10, ctx.compute.max * 10)}
    ingress_settings      = ${lb ? '"ALLOW_INTERNAL_AND_GCLB"' : '"ALLOW_ALL"'}
    service_account_email = google_service_account.app.email
    direct_vpc_egress     = "VPC_EGRESS_PRIVATE_RANGES_ONLY"
    environment_variables = {
${appEnv.map(([k, v]) => `      ${k} = ${v}`).join('\n')}
    }

    direct_vpc_network_interface {
      network    = google_compute_network.main.id
      subnetwork = google_compute_subnetwork.app.id
    }

    secret_environment_variables {
      key        = "DB_PASSWORD"
      project_id = var.project_id
      secret     = google_secret_manager_secret.db_password.secret_id
      version    = "latest"
    }
  }

  depends_on = [google_secret_manager_secret_iam_member.app_db_password]
}
${apiGateway ? `
resource "google_service_account" "gateway" {
  account_id   = "\${substr(local.name, 0, 20)}-apigw"
  display_name = "\${local.name} API Gateway"
}

# API Gateway calls the function's underlying Cloud Run service with its own identity.
resource "google_cloud_run_v2_service_iam_member" "gateway_invoker" {
  name     = google_cloudfunctions2_function.api.service_config[0].service
  location = var.region
  role     = "roles/run.invoker"
  member   = "serviceAccount:\${google_service_account.gateway.email}"
}

resource "google_api_gateway_api" "main" {
  provider = google-beta
  api_id   = "\${local.name}-api"
}

resource "google_api_gateway_api_config" "main" {
  provider             = google-beta
  api                  = google_api_gateway_api.main.api_id
  api_config_id_prefix = "\${local.name}-"

  openapi_documents {
    document {
      path = "openapi.yaml"
      contents = base64encode(yamlencode({
        swagger = "2.0"
        info    = { title = local.name, version = "1.0.0" }
        schemes = ["https"]
        x-google-backend = {
          address          = google_cloudfunctions2_function.api.service_config[0].uri
          path_translation = "APPEND_PATH_TO_ADDRESS"
        }
        paths = {
          "/{path=**}" = {
            x-google-backend = { address = google_cloudfunctions2_function.api.service_config[0].uri }
            get              = { operationId = "get", responses = { "200" = { description = "OK" } } }
            post             = { operationId = "post", responses = { "200" = { description = "OK" } } }
          }
        }
      }))
    }
  }

  gateway_config {
    backend_config {
      google_service_account = google_service_account.gateway.email
    }
  }

  lifecycle {
    create_before_destroy = true
  }
}

resource "google_api_gateway_gateway" "main" {
  provider   = google-beta
  region     = var.region
  api_config = google_api_gateway_api_config.main.id
  gateway_id = "\${local.name}-gw"
}
` : `
# Traffic arrives through the load balancer; the function is not publicly invokable otherwise.
resource "google_cloud_run_v2_service_iam_member" "public" {
  name     = google_cloudfunctions2_function.api.service_config[0].service
  location = var.region
  role     = "roles/run.invoker"
  member   = "allUsers"
}
`}`;
    files['src/index.js'] = `// Placeholder HTTP function — replace with your application code.
exports.handler = (req, res) => {
  res.json({ ok: true, path: req.path });
};
`;
    files['src/package.json'] = `${JSON.stringify({ name: 'api', version: '1.0.0', main: 'index.js' }, null, 2)}\n`;
  }

  // Load balancer + CDN + Cloud Armor.
  if (lb) {
    const backendGroup = vm
      ? 'google_compute_region_instance_group_manager.app.instance_group'
      : 'google_compute_region_network_endpoint_group.app.id';
    compute += `${vm ? '' : `
resource "google_compute_region_network_endpoint_group" "app" {
  name                  = "\${local.name}-neg"
  region                = var.region
  network_endpoint_type = "SERVERLESS"
${paas ? `
  cloud_run {
    service = google_cloud_run_v2_service.app.name
  }
` : `
  cloud_function {
    function = google_cloudfunctions2_function.api.name
  }
`}}
`}
resource "google_compute_global_address" "lb" {
  name = "\${local.name}-lb"
}

resource "google_compute_managed_ssl_certificate" "main" {
  name = "\${local.name}-cert"

  managed {
    domains = [var.domain_name]
  }
}

resource "google_compute_backend_service" "app" {
  name                  = "\${local.name}-backend"
  load_balancing_scheme = "EXTERNAL_MANAGED"
  protocol              = ${vm ? '"HTTP"' : '"HTTPS"'}
${vm ? '  port_name             = "http"\n  health_checks         = [google_compute_health_check.app.id]\n  timeout_sec           = 30\n' : ''}  enable_cdn            = ${f.cdn}
  security_policy       = ${f.waf ? 'google_compute_security_policy.main.id' : 'null'}

  backend {
    group = ${backendGroup}${vm ? '\n    balancing_mode  = "UTILIZATION"\n    capacity_scaler = 1.0' : ''}
  }
${f.cdn ? `
  cdn_policy {
    cache_mode  = "CACHE_ALL_STATIC"
    default_ttl = 3600
    max_ttl     = 86400

    cache_key_policy {
      include_host         = true
      include_protocol     = true
      include_query_string = true
    }
  }
` : ''}
  log_config {
    enable      = true
    sample_rate = ${f.regulated ? '1.0' : '0.5'}
  }
}

resource "google_compute_url_map" "https" {
  name            = "\${local.name}-https"
  default_service = google_compute_backend_service.app.id
}

resource "google_compute_target_https_proxy" "main" {
  name             = "\${local.name}-https"
  url_map          = google_compute_url_map.https.id
  ssl_certificates = [google_compute_managed_ssl_certificate.main.id]
}

resource "google_compute_global_forwarding_rule" "https" {
  name                  = "\${local.name}-https"
  load_balancing_scheme = "EXTERNAL_MANAGED"
  ip_address            = google_compute_global_address.lb.id
  port_range            = "443"
  target                = google_compute_target_https_proxy.main.id
}

# Plain HTTP only redirects to HTTPS.
resource "google_compute_url_map" "http_redirect" {
  name = "\${local.name}-http-redirect"

  default_url_redirect {
    https_redirect         = true
    redirect_response_code = "MOVED_PERMANENTLY_DEFAULT"
    strip_query            = false
  }
}

resource "google_compute_target_http_proxy" "redirect" {
  name    = "\${local.name}-http-redirect"
  url_map = google_compute_url_map.http_redirect.id
}

resource "google_compute_global_forwarding_rule" "http" {
  name                  = "\${local.name}-http"
  load_balancing_scheme = "EXTERNAL_MANAGED"
  ip_address            = google_compute_global_address.lb.id
  port_range            = "80"
  target                = google_compute_target_http_proxy.redirect.id
}
`;
  }
  files['compute.tf'] = compute;

  // ---------------------------------------------------------------- data
  files['data.tf'] = `
resource "google_sql_database_instance" "main" {
  name                = "\${local.name}-pg"
  database_version    = "POSTGRES_17"
  region              = var.region
  encryption_key_name = ${kmsKey}
  deletion_protection = true

  settings {
    tier                        = var.db_tier
    edition                     = "ENTERPRISE"
    availability_type           = ${regionalSql ? '"REGIONAL"' : '"ZONAL"'}
    disk_type                   = "PD_SSD"
    disk_size                   = var.db_disk_size_gb
    disk_autoresize             = true
    deletion_protection_enabled = true

    ip_configuration {
      ipv4_enabled                                  = false
      private_network                               = google_compute_network.main.id
      ssl_mode                                      = "ENCRYPTED_ONLY"
      enable_private_path_for_google_cloud_services = true
    }

    backup_configuration {
      enabled                        = true
      point_in_time_recovery_enabled = true
      start_time                     = "02:00"

      backup_retention_settings {
        retained_backups = ${ctx.db.backupDays}
      }
    }

    insights_config {
      query_insights_enabled = true
    }
${f.regulated ? `
    database_flags {
      name  = "cloudsql.enable_pgaudit"
      value = "on"
    }

    database_flags {
      name  = "log_connections"
      value = "on"
    }
` : ''}  }

  depends_on = [google_service_networking_connection.private_services${kms ? ', google_kms_crypto_key_iam_member.service_agents' : ''}]
}

resource "google_sql_database" "app" {
  name     = "app"
  instance = google_sql_database_instance.main.name
}

resource "random_password" "db" {
  length  = 32
  special = false
}

resource "google_sql_user" "app" {
  name     = "app"
  instance = google_sql_database_instance.main.name
  password = random_password.db.result
}
${f.cache ? `
resource "google_redis_instance" "main" {
  name                    = "\${local.name}-cache"
  tier                    = ${f.cacheHa ? '"STANDARD_HA"' : '"BASIC"'}
  memory_size_gb          = var.cache_memory_gb
  region                  = var.region
  redis_version           = "REDIS_7_2"
  authorized_network      = google_compute_network.main.id
  connect_mode            = "PRIVATE_SERVICE_ACCESS"
  auth_enabled            = true
  transit_encryption_mode = "SERVER_AUTHENTICATION"
  customer_managed_key    = ${kmsKey}

  depends_on = [google_service_networking_connection.private_services]
}
` : ''}
resource "google_storage_bucket" "assets" {
  name                        = "\${local.name}-assets-\${var.project_id}"
  location                    = var.region
  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"

  versioning {
    enabled = true
  }
${kms ? `
  encryption {
    default_kms_key_name = google_kms_crypto_key.main.id
  }
` : ''}
  depends_on = [google_project_service.apis${kms ? ', google_kms_crypto_key_iam_member.service_agents' : ''}]
}
${f.queue ? `
resource "google_pubsub_topic" "jobs" {
  name         = "\${local.name}-jobs"
  kms_key_name = ${kmsKey}
}

resource "google_pubsub_topic" "jobs_dead_letter" {
  name         = "\${local.name}-jobs-dlq"
  kms_key_name = ${kmsKey}
}

resource "google_pubsub_subscription" "jobs" {
  name                 = "\${local.name}-jobs-worker"
  topic                = google_pubsub_topic.jobs.id
  ack_deadline_seconds = 60

  dead_letter_policy {
    dead_letter_topic     = google_pubsub_topic.jobs_dead_letter.id
    max_delivery_attempts = 5
  }

  retry_policy {
    minimum_backoff = "10s"
    maximum_backoff = "600s"
  }
}
` : ''}`;

  // ---------------------------------------------------------------- edge (Cloud Armor)
  if (f.waf) {
    const preconfigured = ['sqli-v33-stable', 'xss-v33-stable', 'lfi-v33-stable', 'rce-v33-stable', ...(f.regulated ? ['protocolattack-v33-stable', 'scannerdetection-v33-stable'] : [])];
    files['edge.tf'] = `
resource "google_compute_security_policy" "main" {
  name        = "\${local.name}-armor"
  description = "OWASP preconfigured rules and per-IP rate limiting"
  type        = "CLOUD_ARMOR"
${preconfigured
  .map(
    (rule, i) => `
  rule {
    action      = "deny(403)"
    priority    = ${1000 + i * 10}
    description = ${str(rule.replace(/-v\d+-stable$/, '').toUpperCase())}

    match {
      expr {
        expression = ${str(`evaluatePreconfiguredWaf('${rule}')`)}
      }
    }
  }
`,
  )
  .join('')}
  rule {
    action      = "throttle"
    priority    = 2000
    description = "Per-IP rate limit"

    match {
      versioned_expr = "SRC_IPS_V1"

      config {
        src_ip_ranges = ["*"]
      }
    }

    rate_limit_options {
      conform_action = "allow"
      exceed_action  = "deny(429)"
      enforce_on_key = "IP"

      rate_limit_threshold {
        count        = 2000
        interval_sec = 300
      }
    }
  }

  rule {
    action      = "allow"
    priority    = 2147483647
    description = "Default allow"

    match {
      versioned_expr = "SRC_IPS_V1"

      config {
        src_ip_ranges = ["*"]
      }
    }
  }
}
`;
  }

  // ---------------------------------------------------------------- security
  const agents = [
    'gcp-sa-cloud-sql',
    'gs-project-accounts',
    'compute-system',
    ...(f.cache ? ['cloud-redis'] : []),
    ...(f.queue ? ['gcp-sa-pubsub'] : []),
    ...(paas || serverless ? ['serverless-robot-prod'] : []),
    ...(k8s ? ['container-engine-robot'] : []),
    'gcp-sa-secretmanager',
  ];
  files['security.tf'] = `${kms ? `
# Customer-managed encryption key used by every data service.
resource "google_kms_key_ring" "main" {
  name     = "\${local.name}-keys"
  location = var.region

  depends_on = [google_project_service.apis]
}

resource "google_kms_crypto_key" "main" {
  name            = "\${local.name}-data"
  key_ring        = google_kms_key_ring.main.id
  purpose         = "ENCRYPT_DECRYPT"
  rotation_period = "7776000s"

  lifecycle {
    prevent_destroy = true
  }
}

# Google service agents that encrypt data with the key on our behalf.
resource "google_kms_crypto_key_iam_member" "service_agents" {
  for_each      = toset(${JSON.stringify(agents).replace(/","/g, '", "')})
  crypto_key_id = google_kms_crypto_key.main.id
  role          = "roles/cloudkms.cryptoKeyEncrypterDecrypter"
  member        = "serviceAccount:service-\${data.google_project.current.number}@\${each.value}.iam.gserviceaccount.com"
}
` : ''}
resource "google_secret_manager_secret" "db_password" {
  secret_id = "\${local.name}-db-password"

  replication {
    user_managed {
      replicas {
        location = var.region
${kms ? `
        customer_managed_encryption {
          kms_key_name = google_kms_crypto_key.main.id
        }
` : ''}      }
    }
  }

  depends_on = [google_project_service.apis]
}

resource "google_secret_manager_secret_version" "db_password" {
  secret      = google_secret_manager_secret.db_password.id
  secret_data = random_password.db.result
}

# Application secrets (API keys, third-party credentials). Add versions outside Terraform.
resource "google_secret_manager_secret" "app" {
  secret_id = "\${local.name}-app"

  replication {
    auto {}
  }

  depends_on = [google_project_service.apis]
}
`;

  // ---------------------------------------------------------------- observability
  files['observability.tf'] = `
resource "google_logging_project_bucket_config" "default" {
  project        = var.project_id
  location       = "global"
  bucket_id      = "_Default"
  retention_days = var.log_retention_days
}

resource "google_monitoring_notification_channel" "email" {
  count        = var.alert_email == "" ? 0 : 1
  display_name = "\${local.name} operations"
  type         = "email"

  labels = {
    email_address = var.alert_email
  }
}

resource "google_monitoring_alert_policy" "db_cpu" {
  display_name          = "\${local.name} database CPU high"
  combiner              = "OR"
  notification_channels = google_monitoring_notification_channel.email[*].id

  conditions {
    display_name = "Cloud SQL CPU > 80%"

    condition_threshold {
      filter          = "resource.type = \\"cloudsql_database\\" AND metric.type = \\"cloudsql.googleapis.com/database/cpu/utilization\\""
      comparison      = "COMPARISON_GT"
      threshold_value = 0.8
      duration        = "600s"

      aggregations {
        alignment_period   = "300s"
        per_series_aligner = "ALIGN_MEAN"
      }
    }
  }
}
`;

  // ---------------------------------------------------------------- DR
  if (f.dr) {
    files['dr.tf'] = `
# Warm standby: a cross-region read replica, promoted during a regional failover.
${kms ? `resource "google_kms_key_ring" "dr" {
  name     = "\${local.name}-keys-dr"
  location = var.dr_region
}

resource "google_kms_crypto_key" "dr" {
  name            = "\${local.name}-data-dr"
  key_ring        = google_kms_key_ring.dr.id
  rotation_period = "7776000s"
}

resource "google_kms_crypto_key_iam_member" "dr_sql" {
  crypto_key_id = google_kms_crypto_key.dr.id
  role          = "roles/cloudkms.cryptoKeyEncrypterDecrypter"
  member        = "serviceAccount:service-\${data.google_project.current.number}@gcp-sa-cloud-sql.iam.gserviceaccount.com"
}

` : ''}resource "google_sql_database_instance" "replica" {
  name                 = "\${local.name}-pg-replica"
  database_version     = "POSTGRES_17"
  region               = var.dr_region
  master_instance_name = google_sql_database_instance.main.name
  encryption_key_name  = ${kms ? 'google_kms_crypto_key.dr.id' : 'null'}
  deletion_protection  = true

  replica_configuration {
    failover_target = false
  }

  settings {
    tier              = var.db_tier
    edition           = "ENTERPRISE"
    availability_type = "ZONAL"
    disk_autoresize   = true

    ip_configuration {
      ipv4_enabled    = false
      private_network = google_compute_network.main.id
      ssl_mode        = "ENCRYPTED_ONLY"
    }
  }
${kms ? '\n  depends_on = [google_kms_crypto_key_iam_member.dr_sql]\n' : ''}}
`;
  }

  // ---------------------------------------------------------------- outputs
  const outputs: [string, string, string][] = [];
  if (lb) outputs.push(['load_balancer_ip', 'google_compute_global_address.lb.address', 'Create an A record for var.domain_name pointing here.']);
  if (paas) outputs.push(['cloud_run_url', 'google_cloud_run_v2_service.app.uri', 'Cloud Run service URL.']);
  if (apiGateway) outputs.push(['api_gateway_hostname', 'google_api_gateway_gateway.main.default_hostname', 'API Gateway hostname.']);
  if (serverless) outputs.push(['function_uri', 'google_cloudfunctions2_function.api.service_config[0].uri', 'Function URL.']);
  if (k8s) {
    outputs.push(['cluster_name', 'google_container_cluster.main.name', 'GKE cluster (gcloud container clusters get-credentials ...).']);
    outputs.push(['gateway_ip', 'google_compute_global_address.gateway.address', 'Static IP for your Gateway manifest.']);
    if (f.waf) outputs.push(['cloud_armor_policy', 'google_compute_security_policy.main.name', 'Reference from a GCPBackendPolicy.']);
  }
  outputs.push(['database_private_ip', 'google_sql_database_instance.main.private_ip_address', 'Cloud SQL private IP.']);
  outputs.push(['database_connection_name', 'google_sql_database_instance.main.connection_name', 'For the Cloud SQL Auth Proxy / connectors.']);
  outputs.push(['database_password_secret', 'google_secret_manager_secret.db_password.id', 'Secret Manager secret holding the database password.']);
  if (f.cache) outputs.push(['cache_host', 'google_redis_instance.main.host', 'Memorystore host (TLS, AUTH enabled).']);
  outputs.push(['assets_bucket', 'google_storage_bucket.assets.name', 'Bucket for documents, media and static assets.']);
  if (f.queue) outputs.push(['jobs_topic', 'google_pubsub_topic.jobs.id', 'Pub/Sub topic for background jobs.']);
  files['outputs.tf'] = outputs
    .map(([n, v, d]) => `output "${n}" {\n  description = ${str(d)}\n  value       = ${v}\n}\n`)
    .join('\n');

  files['terraform.tfvars.example'] = [
    'project_id = "my-project-id"',
    `region = ${str(ctx.region)}`,
    lb ? 'domain_name = "app.example.com"' : '',
    paas ? 'container_image = "REGION-docker.pkg.dev/PROJECT/app/app:1.0.0"' : '',
    'alert_email = "ops@example.com"',
  ]
    .filter(Boolean)
    .join('\n')
    .concat('\n');

  const mapping = [
    { component: 'Networking', resources: `Custom-mode VPC, subnet with Private Google Access, Private Service Access${f.nat ? ', Cloud Router + Cloud NAT' : ''}${f.regulated ? ', VPC flow logs' : ''}` },
    {
      component: 'Compute',
      resources: paas
        ? `Cloud Run service (${ctx.compute.min}–${ctx.compute.max} instances, Direct VPC egress)`
        : vm
          ? `Instance template (Shielded VM, OS Login, no public IP), regional MIG with autohealing and autoscaler (${ctx.compute.min}–${ctx.compute.max})`
          : k8s
            ? `GKE Standard (${f.ha ? 'regional' : 'zonal'}, private nodes, Dataplane V2, Workload Identity, Gateway API), autoscaled node pool (${ctx.compute.min}–${ctx.compute.max})`
            : 'Cloud Run functions (Node.js 22) with Direct VPC egress',
    },
    ...(lb ? [{ component: 'Ingress', resources: `Global external Application Load Balancer, Google-managed certificate, HTTP→HTTPS redirect${f.cdn ? ', Cloud CDN' : ''}` }] : []),
    ...(apiGateway ? [{ component: 'Ingress', resources: 'API Gateway (OpenAPI config, dedicated invoker identity)' }] : []),
    { component: 'Database', resources: `Cloud SQL for PostgreSQL 17 (${regionalSql ? 'regional HA' : 'zonal'}), private IP only, PITR, Query Insights` },
    ...(f.cache ? [{ component: 'Cache', resources: `Memorystore for Redis (${f.cacheHa ? 'Standard HA' : 'Basic'}), AUTH + in-transit encryption` }] : []),
    { component: 'Object storage', resources: 'Cloud Storage bucket — uniform access, public access prevention, versioning' },
    ...(f.queue ? [{ component: 'Queue', resources: 'Pub/Sub topic and subscription with dead-letter topic' }] : []),
    ...(f.waf ? [{ component: 'WAF', resources: 'Cloud Armor policy with preconfigured OWASP rules and per-IP rate limiting' }] : []),
    { component: 'Security', resources: `${kms ? 'Cloud KMS key with service-agent grants, ' : ''}Secret Manager, least-privilege service accounts` },
    { component: 'Operations', resources: 'Log retention, email notification channel, Cloud SQL CPU alert' },
    ...(f.dr ? [{ component: 'Disaster recovery', resources: `Cross-region Cloud SQL read replica in ${ctx.drRegion}` }] : []),
  ];

  const notes: string[] = [];
  if (k8s) notes.push('Ingress is provisioned by the GKE Gateway API: create a Gateway using the reserved static IP' + (f.waf ? ' and attach the Cloud Armor policy with a GCPBackendPolicy' : '') + '. The app identity is bound to Kubernetes service account `app/app`.');
  if (serverless && lb) notes.push('Cloud CDN and Cloud Armor attach to a load balancer, so the function is fronted by a global Application Load Balancer instead of API Gateway.');
  if (lb) notes.push('The Google-managed certificate becomes active only after the DNS record for `domain_name` points at the load balancer IP.');
  if (kms) notes.push('Some Google service agents are created lazily; if an apply fails on a KMS grant, run `gcloud beta services identity create --service=<api>` for that service and re-apply.');
  notes.push('The generated database password is stored in Terraform state — use an encrypted remote backend.');
  notes.push('Security Command Center is enabled at the organisation level and is not created here.');

  return {
    files,
    prerequisites: ['`gcloud auth application-default login` with Owner or equivalent on the target project', 'Billing enabled on the project'],
    requiredInputs: [
      { name: 'project_id', description: 'Google Cloud project ID' },
      ...(lb ? [{ name: 'domain_name', description: 'Public hostname for the managed certificate' }] : []),
    ],
    mapping,
    notes,
  };
}
