import type { IacContext } from './context';
import { str, strMap } from './hcl';
import type { GeneratedFiles } from './index';

/** OCI PostgreSQL flex shape sizing (1 OCPU = 2 vCPUs). */
const PG_OCPU = [1, 2, 4, 8];
const PG_MEMORY_GB = [16, 32, 64, 128];

/**
 * OCI WAF protection capability groups (OWASP collaborative rule groups). Keys are OCI-defined;
 * review them against the WAF console's capability list for your tenancy before applying.
 */
const WAF_CAPABILITIES: [string, string][] = [
  ['9300000', 'Local file inclusion'],
  ['9320000', 'Remote code execution (Unix)'],
  ['9330000', 'PHP injection'],
  ['9410000', 'Cross-site scripting'],
  ['9420000', 'SQL injection'],
];

/** Oracle Cloud: VCN with NAT/service gateways, pattern-specific compute, OCI Database with PostgreSQL, OCI Cache, Object Storage, Queue, LB + WAF. */
export function generateOci(ctx: IacContext): GeneratedFiles {
  const f = ctx.flags;
  const pattern = ctx.option.pattern.id;
  const serverless = pattern === 'serverless';
  const k8s = pattern === 'kubernetes';
  const paas = pattern === 'container_paas';
  const vm = pattern === 'vm';
  // A flexible load balancer fronts VMs and container instances; functions use API Gateway; OKE
  // provisions its load balancers from Kubernetes Services.
  const lb = vm || paas;
  const kms = f.regulated;
  const kmsKey = kms ? 'oci_kms_key.main.id' : 'null';
  const lbMaxMbps = Math.min(8000, Math.max(100, Math.ceil(ctx.req.scale.peakRps * 0.5 / 10) * 10));

  const files: Record<string, string> = {};

  files['versions.tf'] = `
terraform {
  required_version = ">= 1.6"
  required_providers {
    oci = {
      source  = "oracle/oci"
      version = "~> 9.0"
    }
  }
}
`;

  files['providers.tf'] = `
# Authenticates with ~/.oci/config (API key) by default; see the OCI provider docs for alternatives.
provider "oci" {
  region              = var.region
  config_file_profile = var.oci_profile
}
`;

  files['variables.tf'] = `
variable "tenancy_ocid" {
  description = "Tenancy OCID (used to list availability domains and create IAM policies)."
  type        = string
}

variable "compartment_ocid" {
  description = "Compartment to deploy into."
  type        = string
}

variable "oci_profile" {
  description = "Profile in ~/.oci/config."
  type        = string
  default     = "DEFAULT"
}

variable "project_name" {
  description = "Prefix for resource names."
  type        = string
  default     = ${str(ctx.name)}
}

variable "region" {
  description = "Primary OCI region."
  type        = string
  default     = ${str(ctx.region)}
}
${f.dr ? `
variable "dr_region" {
  description = "Region receiving cross-region database backup copies."
  type        = string
  default     = ${str(ctx.drRegion)}
}
` : ''}
variable "vcn_cidr" {
  description = "CIDR range for the VCN."
  type        = string
  default     = "10.40.0.0/16"
}
${lb ? `
variable "certificate_ocid" {
  description = "OCI Certificates service certificate for the load balancer's HTTPS listener."
  type        = string
}
` : ''}${paas ? `
variable "container_image" {
  description = "Application container image."
  type        = string
  default     = "docker.io/library/nginx:stable-alpine"
}

variable "instance_count" {
  description = "Container instances (1 OCPU / 2 GiB each) spread across availability domains."
  type        = number
  default     = ${ctx.compute.desired}
}
` : ''}${vm || k8s ? `
variable "shape" {
  description = "Flexible shape for ${k8s ? 'worker nodes' : 'application servers'}."
  type        = string
  default     = "VM.Standard.E5.Flex"
}

variable "ocpus" {
  description = "OCPUs per ${k8s ? 'node' : 'instance'} (1 OCPU = 2 vCPUs, matching the proposal's 2 vCPU / 8 GiB)."
  type        = number
  default     = 1
}

variable "memory_gbs" {
  description = "Memory per ${k8s ? 'node' : 'instance'}."
  type        = number
  default     = 8
}

variable "min_size" {
  description = "Minimum ${k8s ? 'nodes' : 'instances'}."
  type        = number
  default     = ${ctx.compute.min}
}

variable "desired_size" {
  description = "Initial ${k8s ? 'nodes' : 'instances'}."
  type        = number
  default     = ${ctx.compute.desired}
}

variable "max_size" {
  description = "Maximum ${k8s ? 'nodes' : 'instances'}."
  type        = number
  default     = ${ctx.compute.max}
}
` : ''}${vm ? `
variable "ssh_public_key" {
  description = "SSH public key for break-glass access (prefer OCI Bastion sessions)."
  type        = string
}
` : ''}${k8s ? `
variable "kubernetes_version" {
  description = "OKE Kubernetes version (null = newest available)."
  type        = string
  default     = null
}
` : ''}${serverless ? `
variable "function_image" {
  description = "Function image in OCI Registry (same region), e.g. iad.ocir.io/namespace/app/api:1.0.0."
  type        = string
}
` : ''}
variable "db_ocpus" {
  description = "PostgreSQL OCPUs (${ctx.option.sizing.db.label} in the proposal)."
  type        = number
  default     = ${PG_OCPU[ctx.db.tier]}
}

variable "db_memory_gbs" {
  description = "PostgreSQL memory."
  type        = number
  default     = ${PG_MEMORY_GB[ctx.db.tier]}
}
${f.cache ? `
variable "cache_memory_gbs" {
  description = "Memory per OCI Cache node."
  type        = number
  default     = ${6 * ctx.cacheSize}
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
  tags = ${strMap(ctx.tags)}
  ads  = data.oci_identity_availability_domains.all.availability_domains[*].name
}

data "oci_identity_availability_domains" "all" {
  compartment_id = var.tenancy_ocid
}

data "oci_objectstorage_namespace" "current" {
  compartment_id = var.compartment_ocid
}
`;

  // ---------------------------------------------------------------- network
  files['network.tf'] = `
resource "oci_core_vcn" "main" {
  compartment_id = var.compartment_ocid
  display_name   = "\${local.name}-vcn"
  cidr_blocks    = [var.vcn_cidr]
  dns_label      = substr(replace(local.name, "-", ""), 0, 15)
  freeform_tags  = local.tags
}

resource "oci_core_internet_gateway" "main" {
  compartment_id = var.compartment_ocid
  vcn_id         = oci_core_vcn.main.id
  display_name   = "\${local.name}-igw"
}

resource "oci_core_nat_gateway" "main" {
  compartment_id = var.compartment_ocid
  vcn_id         = oci_core_vcn.main.id
  display_name   = "\${local.name}-nat"
}

data "oci_core_services" "all" {
  filter {
    name   = "name"
    values = ["All .* Services In Oracle Services Network"]
    regex  = true
  }
}

# Private access to Oracle services (Object Storage, Vault, registry) without traversing the internet.
resource "oci_core_service_gateway" "main" {
  compartment_id = var.compartment_ocid
  vcn_id         = oci_core_vcn.main.id
  display_name   = "\${local.name}-sgw"

  services {
    service_id = data.oci_core_services.all.services[0].id
  }
}

resource "oci_core_route_table" "public" {
  compartment_id = var.compartment_ocid
  vcn_id         = oci_core_vcn.main.id
  display_name   = "\${local.name}-public"

  route_rules {
    destination       = "0.0.0.0/0"
    destination_type  = "CIDR_BLOCK"
    network_entity_id = oci_core_internet_gateway.main.id
  }
}

resource "oci_core_route_table" "private" {
  compartment_id = var.compartment_ocid
  vcn_id         = oci_core_vcn.main.id
  display_name   = "\${local.name}-private"

  route_rules {
    destination       = "0.0.0.0/0"
    destination_type  = "CIDR_BLOCK"
    network_entity_id = oci_core_nat_gateway.main.id
  }

  route_rules {
    destination       = data.oci_core_services.all.services[0].cidr_block
    destination_type  = "SERVICE_CIDR_BLOCK"
    network_entity_id = oci_core_service_gateway.main.id
  }
}

resource "oci_core_subnet" "public" {
  compartment_id             = var.compartment_ocid
  vcn_id                     = oci_core_vcn.main.id
  display_name               = "\${local.name}-public"
  cidr_block                 = cidrsubnet(var.vcn_cidr, 8, 0)
  dns_label                  = "pub"
  route_table_id             = oci_core_route_table.public.id
  prohibit_public_ip_on_vnic = false
}

resource "oci_core_subnet" "app" {
  compartment_id             = var.compartment_ocid
  vcn_id                     = oci_core_vcn.main.id
  display_name               = "\${local.name}-app"
  cidr_block                 = cidrsubnet(var.vcn_cidr, 4, 1)
  dns_label                  = "app"
  route_table_id             = oci_core_route_table.private.id
  prohibit_public_ip_on_vnic = true
}

resource "oci_core_subnet" "data" {
  compartment_id             = var.compartment_ocid
  vcn_id                     = oci_core_vcn.main.id
  display_name               = "\${local.name}-data"
  cidr_block                 = cidrsubnet(var.vcn_cidr, 8, 32)
  dns_label                  = "data"
  route_table_id             = oci_core_route_table.private.id
  prohibit_public_ip_on_vnic = true
}

# Network security groups: least-privilege paths between tiers.
resource "oci_core_network_security_group" "app" {
  compartment_id = var.compartment_ocid
  vcn_id         = oci_core_vcn.main.id
  display_name   = "\${local.name}-app"
}

resource "oci_core_network_security_group" "data" {
  compartment_id = var.compartment_ocid
  vcn_id         = oci_core_vcn.main.id
  display_name   = "\${local.name}-data"
}

resource "oci_core_network_security_group_security_rule" "app_egress" {
  network_security_group_id = oci_core_network_security_group.app.id
  direction                 = "EGRESS"
  protocol                  = "all"
  destination               = "0.0.0.0/0"
  destination_type          = "CIDR_BLOCK"
}
${[
  ['postgres', 5432],
  ...(f.cache ? ([['cache', 6379]] as [string, number][]) : []),
]
  .map(
    ([name, port]) => `
resource "oci_core_network_security_group_security_rule" "data_${name}" {
  network_security_group_id = oci_core_network_security_group.data.id
  direction                 = "INGRESS"
  protocol                  = "6"
  source                    = oci_core_network_security_group.app.id
  source_type               = "NETWORK_SECURITY_GROUP"

  tcp_options {
    destination_port_range {
      min = ${port}
      max = ${port}
    }
  }
}
`,
  )
  .join('')}${lb || serverless ? `
resource "oci_core_network_security_group" "edge" {
  compartment_id = var.compartment_ocid
  vcn_id         = oci_core_vcn.main.id
  display_name   = "\${local.name}-edge"
}

resource "oci_core_network_security_group_security_rule" "edge_https" {
  network_security_group_id = oci_core_network_security_group.edge.id
  direction                 = "INGRESS"
  protocol                  = "6"
  source                    = "0.0.0.0/0"
  source_type               = "CIDR_BLOCK"

  tcp_options {
    destination_port_range {
      min = 443
      max = 443
    }
  }
}
${lb ? `
resource "oci_core_network_security_group_security_rule" "edge_http" {
  network_security_group_id = oci_core_network_security_group.edge.id
  direction                 = "INGRESS"
  protocol                  = "6"
  source                    = "0.0.0.0/0"
  source_type               = "CIDR_BLOCK"

  tcp_options {
    destination_port_range {
      min = 80
      max = 80
    }
  }
}

resource "oci_core_network_security_group_security_rule" "edge_egress" {
  network_security_group_id = oci_core_network_security_group.edge.id
  direction                 = "EGRESS"
  protocol                  = "6"
  destination               = oci_core_network_security_group.app.id
  destination_type          = "NETWORK_SECURITY_GROUP"
}

resource "oci_core_network_security_group_security_rule" "app_from_edge" {
  network_security_group_id = oci_core_network_security_group.app.id
  direction                 = "INGRESS"
  protocol                  = "6"
  source                    = oci_core_network_security_group.edge.id
  source_type               = "NETWORK_SECURITY_GROUP"

  tcp_options {
    destination_port_range {
      min = 80
      max = 80
    }
  }
}
` : ''}` : ''}`;

  // ---------------------------------------------------------------- compute
  const appEnv: [string, string][] = [
    ['DB_HOST', 'oci_psql_db_system.main.network_details[0].primary_db_endpoint_private_ip'],
    ['DB_PASSWORD_SECRET_ID', 'oci_vault_secret.db_password.id'],
    ['OBJECT_STORAGE_BUCKET', 'oci_objectstorage_bucket.assets.name'],
    ['OBJECT_STORAGE_NAMESPACE', 'data.oci_objectstorage_namespace.current.namespace'],
    ...(f.cache ? ([['CACHE_HOST', 'oci_redis_redis_cluster.main.primary_fqdn']] as [string, string][]) : []),
    ...(f.queue ? ([['QUEUE_ID', 'oci_queue_queue.jobs.id']] as [string, string][]) : []),
  ];
  const envMap = `{\n${appEnv.map(([k, v]) => `    ${k} = ${v}`).join('\n')}\n  }`;

  let compute = '';
  if (paas) {
    compute = `
locals {
  app_env = ${envMap}
}

resource "oci_container_instances_container_instance" "app" {
  count                    = var.instance_count
  compartment_id           = var.compartment_ocid
  display_name             = "\${local.name}-app-\${count.index}"
  availability_domain      = local.ads[count.index % length(local.ads)]
  shape                    = "CI.Standard.E4.Flex"
  container_restart_policy = "ALWAYS"
  freeform_tags            = local.tags

  shape_config {
    ocpus         = 1
    memory_in_gbs = 2
  }

  vnics {
    subnet_id             = oci_core_subnet.app.id
    nsg_ids               = [oci_core_network_security_group.app.id]
    is_public_ip_assigned = false
  }

  containers {
    display_name          = "app"
    image_url             = var.container_image
    environment_variables = { for k, v in local.app_env : k => tostring(v) }
  }
}

resource "oci_load_balancer_backend" "app" {
  count            = var.instance_count
  load_balancer_id = oci_load_balancer_load_balancer.main.id
  backendset_name  = oci_load_balancer_backend_set.app.name
  ip_address       = oci_container_instances_container_instance.app[count.index].vnics[0].private_ip
  port             = 80
}
`;
  } else if (vm) {
    compute = `
data "oci_core_images" "oracle_linux" {
  compartment_id           = var.compartment_ocid
  operating_system         = "Oracle Linux"
  operating_system_version = "9"
  shape                    = var.shape
  sort_by                  = "TIMECREATED"
  sort_order               = "DESC"
}

resource "oci_core_instance_configuration" "app" {
  compartment_id = var.compartment_ocid
  display_name   = "\${local.name}-app"

  instance_details {
    instance_type = "compute"

    launch_details {
      compartment_id = var.compartment_ocid
      shape          = var.shape
      freeform_tags  = local.tags
      metadata = {
        ssh_authorized_keys = var.ssh_public_key
        user_data           = filebase64("\${path.module}/scripts/cloud-init.yaml")
      }

      shape_config {
        ocpus         = var.ocpus
        memory_in_gbs = var.memory_gbs
      }

      source_details {
        source_type             = "image"
        image_id                = data.oci_core_images.oracle_linux.images[0].id
        boot_volume_size_in_gbs = "50"
      }

      create_vnic_details {
        subnet_id        = oci_core_subnet.app.id
        assign_public_ip = false
        nsg_ids          = [oci_core_network_security_group.app.id]
      }
    }
  }
}

resource "oci_core_instance_pool" "app" {
  compartment_id            = var.compartment_ocid
  display_name              = "\${local.name}-pool"
  instance_configuration_id = oci_core_instance_configuration.app.id
  size                      = var.desired_size

  dynamic "placement_configurations" {
    for_each = local.ads
    content {
      availability_domain = placement_configurations.value
      primary_subnet_id   = oci_core_subnet.app.id
    }
  }

  load_balancers {
    load_balancer_id = oci_load_balancer_load_balancer.main.id
    backend_set_name = oci_load_balancer_backend_set.app.name
    port             = 80
    vnic_selection   = "PrimaryVnic"
  }

  lifecycle {
    ignore_changes = [size]
  }
}

resource "oci_autoscaling_auto_scaling_configuration" "app" {
  compartment_id       = var.compartment_ocid
  display_name         = "\${local.name}-autoscaling"
  cool_down_in_seconds = 300
  is_enabled           = true

  auto_scaling_resources {
    id   = oci_core_instance_pool.app.id
    type = "instancePool"
  }

  policies {
    display_name = "cpu"
    policy_type  = "threshold"

    capacity {
      initial = var.desired_size
      min     = var.min_size
      max     = var.max_size
    }

    rules {
      display_name = "scale-out"

      action {
        type  = "CHANGE_COUNT_BY"
        value = 1
      }

      metric {
        metric_type = "CPU_UTILIZATION"

        threshold {
          operator = "GT"
          value    = 65
        }
      }
    }

    rules {
      display_name = "scale-in"

      action {
        type  = "CHANGE_COUNT_BY"
        value = -1
      }

      metric {
        metric_type = "CPU_UTILIZATION"

        threshold {
          operator = "LT"
          value    = 30
        }
      }
    }
  }
}
`;
    files['scripts/cloud-init.yaml'] = `#cloud-config
# Placeholder bootstrap: replace with your application install (or use a custom image).
packages:
  - nginx
runcmd:
  - firewall-offline-cmd --add-service=http
  - systemctl restart firewalld
  - systemctl enable --now nginx
`;
  } else if (k8s) {
    compute = `
data "oci_containerengine_cluster_option" "all" {
  cluster_option_id = "all"
}

data "oci_containerengine_node_pool_option" "all" {
  node_pool_option_id = "all"
  compartment_id      = var.compartment_ocid
}

locals {
  k8s_version = coalesce(var.kubernetes_version, reverse(sort(data.oci_containerengine_cluster_option.all.kubernetes_versions))[0])
  # Newest Oracle Linux OKE image for this Kubernetes version (x86, non-GPU).
  node_image_id = [
    for s in data.oci_containerengine_node_pool_option.all.sources : s.image_id
    if length(regexall("Oracle-Linux-[0-9.]+-20.*-OKE-\${trimprefix(local.k8s_version, "v")}", s.source_name)) > 0 && length(regexall("aarch64|GPU", s.source_name)) == 0
  ][0]
}

resource "oci_containerengine_cluster" "main" {
  compartment_id     = var.compartment_ocid
  name               = "\${local.name}-oke"
  vcn_id             = oci_core_vcn.main.id
  kubernetes_version = local.k8s_version
  type               = "ENHANCED_CLUSTER"
  kms_key_id         = ${kmsKey}
  freeform_tags      = local.tags

  endpoint_config {
    subnet_id            = oci_core_subnet.public.id
    is_public_ip_enabled = true
  }

  cluster_pod_network_options {
    cni_type = "OCI_VCN_IP_NATIVE"
  }

  options {
    service_lb_subnet_ids = [oci_core_subnet.public.id]
  }
}

resource "oci_containerengine_node_pool" "general" {
  compartment_id     = var.compartment_ocid
  cluster_id         = oci_containerengine_cluster.main.id
  name               = "general"
  kubernetes_version = local.k8s_version
  node_shape         = var.shape

  node_shape_config {
    ocpus         = var.ocpus
    memory_in_gbs = var.memory_gbs
  }

  node_source_details {
    source_type = "IMAGE"
    image_id    = local.node_image_id
  }

  node_config_details {
    size    = var.desired_size
    nsg_ids = [oci_core_network_security_group.app.id]

    dynamic "placement_configs" {
      for_each = local.ads
      content {
        availability_domain = placement_configs.value
        subnet_id           = oci_core_subnet.app.id
      }
    }

    node_pool_pod_network_option_details {
      cni_type       = "OCI_VCN_IP_NATIVE"
      pod_subnet_ids = [oci_core_subnet.app.id]
    }
  }

  lifecycle {
    ignore_changes = [node_config_details[0].size]
  }
}

# Cluster Autoscaler add-on scales the node pool between min_size and max_size.
resource "oci_containerengine_addon" "autoscaler" {
  cluster_id                       = oci_containerengine_cluster.main.id
  addon_name                       = "ClusterAutoscaler"
  remove_addon_resources_on_delete = true

  configurations {
    key   = "nodes"
    value = "\${var.min_size}:\${var.max_size}:\${oci_containerengine_node_pool.general.id}"
  }
}
`;
  } else {
    compute = `
locals {
  app_env = ${envMap}
}

resource "oci_functions_application" "main" {
  compartment_id             = var.compartment_ocid
  display_name               = "\${local.name}-functions"
  subnet_ids                 = [oci_core_subnet.app.id]
  network_security_group_ids = [oci_core_network_security_group.app.id]
  config                     = { for k, v in local.app_env : k => tostring(v) }
  freeform_tags              = local.tags
}

resource "oci_functions_function" "api" {
  application_id     = oci_functions_application.main.id
  display_name       = "api"
  memory_in_mbs      = "512"
  timeout_in_seconds = 30

  source_details {
    source_type = "CONTAINER_IMAGE"
    image       = var.function_image
  }
}

resource "oci_apigateway_gateway" "main" {
  compartment_id             = var.compartment_ocid
  display_name               = "\${local.name}-gateway"
  endpoint_type              = "PUBLIC"
  subnet_id                  = oci_core_subnet.public.id
  network_security_group_ids = [oci_core_network_security_group.edge.id]
  freeform_tags              = local.tags
}

resource "oci_apigateway_deployment" "api" {
  compartment_id = var.compartment_ocid
  gateway_id     = oci_apigateway_gateway.main.id
  display_name   = "\${local.name}-api"
  path_prefix    = "/api"

  specification {
    request_policies {
      rate_limiting {
        rate_key            = "CLIENT_IP"
        rate_in_requests_per_second = ${Math.max(10, Math.ceil(ctx.req.scale.peakRps))}
      }
    }

    routes {
      path    = "/{path*}"
      methods = ["ANY"]

      backend {
        type        = "ORACLE_FUNCTIONS_BACKEND"
        function_id = oci_functions_function.api.id
      }
    }
  }
}

# API Gateway needs permission to invoke functions in this compartment.
resource "oci_identity_policy" "gateway_functions" {
  compartment_id = var.compartment_ocid
  name           = "\${local.name}-apigw-functions"
  description    = "Allow API Gateway to invoke ${ctx.name} functions"
  statements = [
    "ALLOW any-user to use functions-family in compartment id \${var.compartment_ocid} where ALL {request.principal.type = 'ApiGateway', request.resource.compartment.id = '\${var.compartment_ocid}'}",
  ]
}
`;
  }

  // Load balancer + WAF.
  if (lb) {
    compute += `
resource "oci_load_balancer_load_balancer" "main" {
  compartment_id             = var.compartment_ocid
  display_name               = "\${local.name}-lb"
  shape                      = "flexible"
  subnet_ids                 = [oci_core_subnet.public.id]
  is_private                 = false
  network_security_group_ids = [oci_core_network_security_group.edge.id]
  freeform_tags              = local.tags

  shape_details {
    minimum_bandwidth_in_mbps = 10
    maximum_bandwidth_in_mbps = ${lbMaxMbps}
  }
}

resource "oci_load_balancer_backend_set" "app" {
  load_balancer_id = oci_load_balancer_load_balancer.main.id
  name             = "app"
  policy           = "ROUND_ROBIN"

  health_checker {
    protocol    = "HTTP"
    port        = 80
    url_path    = "/"
    return_code = 200
  }
}

resource "oci_load_balancer_listener" "https" {
  load_balancer_id         = oci_load_balancer_load_balancer.main.id
  name                     = "https"
  default_backend_set_name = oci_load_balancer_backend_set.app.name
  port                     = 443
  protocol                 = "HTTP"

  ssl_configuration {
    certificate_ids         = [var.certificate_ocid]
    protocols               = ["TLSv1.2", "TLSv1.3"]
    verify_peer_certificate = false
  }
}

resource "oci_load_balancer_rule_set" "https_redirect" {
  load_balancer_id = oci_load_balancer_load_balancer.main.id
  name             = "https_redirect"

  items {
    action        = "REDIRECT"
    response_code = 301

    conditions {
      attribute_name  = "PATH"
      attribute_value = "/"
      operator        = "FORCE_LONGEST_PREFIX_MATCH"
    }

    redirect_uri {
      protocol = "HTTPS"
      port     = 443
    }
  }
}

resource "oci_load_balancer_listener" "http" {
  load_balancer_id         = oci_load_balancer_load_balancer.main.id
  name                     = "http"
  default_backend_set_name = oci_load_balancer_backend_set.app.name
  port                     = 80
  protocol                 = "HTTP"
  rule_set_names           = [oci_load_balancer_rule_set.https_redirect.name]
}
`;
  }
  files['compute.tf'] = compute;

  // ---------------------------------------------------------------- edge (WAF)
  if (f.waf && (lb || k8s)) {
    files['edge.tf'] = `
resource "oci_waf_web_app_firewall_policy" "main" {
  compartment_id = var.compartment_ocid
  display_name   = "\${local.name}-waf"

  actions {
    name = "allow"
    type = "ALLOW"
  }

  actions {
    name = "block"
    type = "RETURN_HTTP_RESPONSE"
    code = 403

    body {
      type = "STATIC_TEXT"
      text = "Forbidden"
    }
  }

  actions {
    name = "throttle"
    type = "RETURN_HTTP_RESPONSE"
    code = 429

    body {
      type = "STATIC_TEXT"
      text = "Too many requests"
    }
  }

  request_protection {
${WAF_CAPABILITIES.map(
  ([key, label]) => `
    rules {
      name                       = ${str(label)}
      type                       = "PROTECTION"
      action_name                = "block"
      is_body_inspection_enabled = true

      protection_capabilities {
        key     = ${str(key)}
        version = 1
      }
    }
`,
).join('')}  }

  request_rate_limiting {
    rules {
      name        = "per-client-ip"
      type        = "REQUEST_RATE_LIMITING"
      action_name = "throttle"

      configurations {
        period_in_seconds = 300
        requests_limit    = 2000
      }
    }
  }
}
${lb ? `
resource "oci_waf_web_app_firewall" "main" {
  compartment_id             = var.compartment_ocid
  display_name               = "\${local.name}-waf"
  backend_type               = "LOAD_BALANCER"
  load_balancer_id           = oci_load_balancer_load_balancer.main.id
  web_app_firewall_policy_id = oci_waf_web_app_firewall_policy.main.id
}
` : ''}`;
  }

  // ---------------------------------------------------------------- data
  files['data.tf'] = `
resource "oci_psql_db_system" "main" {
  compartment_id              = var.compartment_ocid
  display_name                = "\${local.name}-pg"
  db_version                  = "16"
  shape                       = "PostgreSQL.VM.Standard.E5.Flex"
  instance_ocpu_count         = var.db_ocpus
  instance_memory_size_in_gbs = var.db_memory_gbs
  instance_count              = ${f.dbHa ? 2 : 1}
  freeform_tags               = local.tags

  network_details {
    subnet_id = oci_core_subnet.data.id
    nsg_ids   = [oci_core_network_security_group.data.id]
  }

  storage_details {
    is_regionally_durable = true
    system_type           = "OCI_OPTIMIZED_STORAGE"
    kms_key_id            = ${kmsKey}
  }

  # The password is generated inside OCI Vault and never passes through Terraform.
  credentials {
    username = "app_admin"

    password_details {
      password_type  = "VAULT_SECRET"
      secret_id      = oci_vault_secret.db_password.id
      secret_version = oci_vault_secret.db_password.current_version_number
    }
  }

  management_policy {
    backup_policy {
      kind           = "DAILY"
      backup_start   = "02:00"
      retention_days = ${ctx.db.backupDays}
${f.dr ? `
      # Cross-region backup copies are the disaster-recovery path for OCI Database with PostgreSQL.
      copy_policy {
        compartment_id   = var.compartment_ocid
        regions          = [var.dr_region]
        retention_period = ${ctx.db.backupDays}
      }
` : ''}    }
  }
}
${f.cache ? `
resource "oci_redis_redis_cluster" "main" {
  compartment_id     = var.compartment_ocid
  display_name       = "\${local.name}-cache"
  node_count         = ${f.cacheHa ? 2 : 1}
  node_memory_in_gbs = var.cache_memory_gbs
  software_version   = "VALKEY_7_2"
  subnet_id          = oci_core_subnet.data.id
  nsg_ids            = [oci_core_network_security_group.data.id]
  freeform_tags      = local.tags
}
` : ''}
resource "oci_objectstorage_bucket" "assets" {
  compartment_id = var.compartment_ocid
  namespace      = data.oci_objectstorage_namespace.current.namespace
  name           = "\${local.name}-assets"
  access_type    = "NoPublicAccess"
  versioning     = "Enabled"
  kms_key_id     = ${kmsKey}
  freeform_tags  = local.tags
}
${f.queue ? `
resource "oci_queue_queue" "jobs" {
  compartment_id                   = var.compartment_ocid
  display_name                     = "\${local.name}-jobs"
  dead_letter_queue_delivery_count = 5
  visibility_in_seconds            = 120
  custom_encryption_key_id         = ${kmsKey}
  freeform_tags                    = local.tags
}
` : ''}`;

  // ---------------------------------------------------------------- security
  files['security.tf'] = `
resource "oci_kms_vault" "main" {
  compartment_id = var.compartment_ocid
  display_name   = "\${local.name}-vault"
  vault_type     = ${kms ? '"VIRTUAL_PRIVATE"' : '"DEFAULT"'}
  freeform_tags  = local.tags
}

resource "oci_kms_key" "main" {
  compartment_id      = var.compartment_ocid
  display_name        = "\${local.name}-data"
  management_endpoint = oci_kms_vault.main.management_endpoint
  protection_mode     = ${kms ? '"HSM"' : '"SOFTWARE"'}

  key_shape {
    algorithm = "AES"
    length    = 32
  }
}

resource "oci_vault_secret" "db_password" {
  compartment_id         = var.compartment_ocid
  vault_id               = oci_kms_vault.main.id
  key_id                 = oci_kms_key.main.id
  secret_name            = "\${local.name}-db-password"
  enable_auto_generation = true

  secret_generation_context {
    generation_type     = "PASSPHRASE"
    generation_template = "DBAAS_DEFAULT_PASSWORD"
    passphrase_length   = 32
  }
}
${kms ? `
# OCI services that encrypt data with the customer-managed key.
resource "oci_identity_policy" "kms_services" {
  compartment_id = var.compartment_ocid
  name           = "\${local.name}-kms-services"
  description    = "Allow OCI services to use the ${ctx.name} data key"
  statements = [
    "ALLOW service objectstorage-\${var.region} to use keys in compartment id \${var.compartment_ocid} where target.key.id = '\${oci_kms_key.main.id}'",
    "ALLOW service blockstorage, oke, postgres to use keys in compartment id \${var.compartment_ocid} where target.key.id = '\${oci_kms_key.main.id}'",
  ]
}
` : ''}`;

  // ---------------------------------------------------------------- observability
  files['observability.tf'] = `
resource "oci_logging_log_group" "main" {
  compartment_id = var.compartment_ocid
  display_name   = "\${local.name}-logs"
}
${lb ? `
resource "oci_logging_log" "lb_access" {
  display_name       = "\${local.name}-lb-access"
  log_group_id       = oci_logging_log_group.main.id
  log_type           = "SERVICE"
  is_enabled         = true
  retention_duration = ${Math.min(180, ctx.logRetentionDays)}

  configuration {
    compartment_id = var.compartment_ocid

    source {
      category    = "access"
      resource    = oci_load_balancer_load_balancer.main.id
      service     = "loadbalancer"
      source_type = "OCISERVICE"
    }
  }
}
` : ''}
resource "oci_ons_notification_topic" "alerts" {
  compartment_id = var.compartment_ocid
  name           = "\${local.name}-alerts"
}

resource "oci_ons_subscription" "email" {
  count          = var.alert_email == "" ? 0 : 1
  compartment_id = var.compartment_ocid
  topic_id       = oci_ons_notification_topic.alerts.id
  protocol       = "EMAIL"
  endpoint       = var.alert_email
}

resource "oci_monitoring_alarm" "db_cpu" {
  compartment_id        = var.compartment_ocid
  metric_compartment_id = var.compartment_ocid
  display_name          = "\${local.name} database CPU high"
  namespace             = "oci_postgresql"
  query                 = "CpuUtilization[5m].mean() > 80"
  severity              = "WARNING"
  is_enabled            = true
  destinations          = [oci_ons_notification_topic.alerts.id]
}
`;

  // ---------------------------------------------------------------- outputs
  const outputs: [string, string, string][] = [];
  if (lb) outputs.push(['load_balancer_ip', 'oci_load_balancer_load_balancer.main.ip_address_details[0].ip_address', 'Point your DNS record here.']);
  if (serverless) outputs.push(['api_endpoint', '"https://${oci_apigateway_gateway.main.hostname}/api"', 'API Gateway endpoint.']);
  if (k8s) {
    outputs.push(['cluster_id', 'oci_containerengine_cluster.main.id', 'OKE cluster (oci ce cluster create-kubeconfig --cluster-id ...).']);
    if (f.waf) outputs.push(['waf_policy_id', 'oci_waf_web_app_firewall_policy.main.id', 'Attach to Service load balancers via the oci.oraclecloud.com/waf-policy-ocid annotation.']);
  }
  outputs.push(['database_private_ip', 'oci_psql_db_system.main.network_details[0].primary_db_endpoint_private_ip', 'PostgreSQL primary endpoint.']);
  outputs.push(['database_password_secret_id', 'oci_vault_secret.db_password.id', 'Vault secret holding the generated database password.']);
  if (f.cache) outputs.push(['cache_endpoint', 'oci_redis_redis_cluster.main.primary_fqdn', 'OCI Cache primary endpoint.']);
  outputs.push(['assets_bucket', 'oci_objectstorage_bucket.assets.name', 'Bucket for documents, media and static assets.']);
  if (f.queue) outputs.push(['jobs_queue_endpoint', 'oci_queue_queue.jobs.messages_endpoint', 'Queue messages endpoint.']);
  files['outputs.tf'] = outputs
    .map(([n, v, d]) => `output "${n}" {\n  description = ${str(d)}\n  value       = ${v}\n}\n`)
    .join('\n');

  files['terraform.tfvars.example'] = [
    'tenancy_ocid = "ocid1.tenancy.oc1..aaaa"',
    'compartment_ocid = "ocid1.compartment.oc1..aaaa"',
    `region = ${str(ctx.region)}`,
    lb ? 'certificate_ocid = "ocid1.certificate.oc1..aaaa"' : '',
    vm ? 'ssh_public_key = "ssh-ed25519 AAAA... ops@example.com"' : '',
    serverless ? 'function_image = "iad.ocir.io/NAMESPACE/app/api:1.0.0"' : '',
    paas ? 'container_image = "iad.ocir.io/NAMESPACE/app/app:1.0.0"' : '',
    'alert_email = "ops@example.com"',
  ]
    .filter(Boolean)
    .join('\n')
    .concat('\n');

  const mapping = [
    { component: 'Networking', resources: 'VCN, public/app/data subnets, internet, NAT and service gateways, network security groups' },
    {
      component: 'Compute',
      resources: paas
        ? `Container Instances (${ctx.compute.desired} × 1 OCPU / 2 GiB across availability domains) registered with the load balancer`
        : vm
          ? `Instance configuration (Oracle Linux 9, no public IP), instance pool across ADs, CPU autoscaling (${ctx.compute.min}–${ctx.compute.max})`
          : k8s
            ? `OKE Enhanced cluster (VCN-native pod networking), node pool across ADs, Cluster Autoscaler add-on (${ctx.compute.min}–${ctx.compute.max})`
            : 'OCI Functions application and function (container image)',
    },
    ...(lb ? [{ component: 'Ingress', resources: 'Flexible load balancer, TLS listener (OCI Certificates), HTTP→HTTPS redirect' }] : []),
    ...(serverless ? [{ component: 'Ingress', resources: 'API Gateway deployment with per-client rate limiting' }] : []),
    { component: 'Database', resources: `OCI Database with PostgreSQL (${f.dbHa ? '2 instances' : 'single instance'}), Vault-generated password${f.dr ? ', cross-region backup copies' : ''}` },
    ...(f.cache ? [{ component: 'Cache', resources: `OCI Cache (Valkey, ${f.cacheHa ? 'primary + replica' : 'single node'})` }] : []),
    { component: 'Object storage', resources: 'Object Storage bucket — private, versioned' },
    ...(f.queue ? [{ component: 'Queue', resources: 'OCI Queue with dead-letter delivery count' }] : []),
    ...(f.waf && (lb || k8s) ? [{ component: 'WAF', resources: 'OCI WAF policy (OWASP protection capabilities, rate limiting)' + (lb ? ' attached to the load balancer' : '') }] : []),
    { component: 'Security', resources: `OCI Vault (${kms ? 'virtual private, HSM key' : 'software key'}), network security groups${kms ? ', KMS service policies' : ''}` },
    { component: 'Operations', resources: `Logging${lb ? ' (load balancer access logs)' : ''}, Notifications topic, PostgreSQL CPU alarm` },
  ];

  const notes: string[] = [];
  if (f.cdn) notes.push('OCI has no first-party CDN; the proposal pairs it with Cloudflare, which is configured outside this project (point Cloudflare at the load balancer and restrict ingress to Cloudflare IP ranges).');
  if (f.waf && serverless) notes.push('OCI WAF attaches to load balancers; the API Gateway deployment applies per-client rate limiting, and request inspection is handled by the third-party edge in front of it.');
  if (f.waf) notes.push('Review the WAF protection-capability keys against the OCI console for your tenancy and tune them in detection mode before enforcing.');
  if (k8s) notes.push('Kubernetes Services of type LoadBalancer provision OCI load balancers in the public subnet' + (f.waf ? '; attach the WAF policy with the `oci.oraclecloud.com/waf-policy-ocid` annotation.' : '.'));
  if (f.dr) notes.push('Disaster recovery for OCI Database with PostgreSQL uses cross-region backup copies (restore in the DR region during failover); RPO is bounded by the backup schedule.');
  notes.push('IAM policies and Cloud Guard are tenancy-level; applying the policies here requires tenancy administrator rights.');
  if (f.regulated) notes.push('OCI Logging retains logs for up to 180 days; archive to Object Storage with a Service Connector for longer audit retention.');

  return {
    files,
    prerequisites: ['An OCI API key configured in `~/.oci/config` with rights to manage resources in the compartment'],
    requiredInputs: [
      { name: 'tenancy_ocid', description: 'Tenancy OCID' },
      { name: 'compartment_ocid', description: 'Target compartment OCID' },
      ...(lb ? [{ name: 'certificate_ocid', description: 'Certificate (OCI Certificates service) for the HTTPS listener' }] : []),
      ...(vm ? [{ name: 'ssh_public_key', description: 'SSH public key for break-glass access' }] : []),
      ...(serverless ? [{ name: 'function_image', description: 'Function image in OCI Registry' }] : []),
    ],
    mapping,
    notes,
  };
}
