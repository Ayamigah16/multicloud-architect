import type { IacContext } from './context';
import { str, strMap } from './hcl';
import type { GeneratedFiles } from './index';

const PG_SKU = ['GP_Standard_D2ds_v5', 'GP_Standard_D4ds_v5', 'GP_Standard_D8ds_v5', 'GP_Standard_D16ds_v5'];
const REDIS_SKU = ['Balanced_B5', 'Balanced_B10'];
/** Flexible Server only accepts these storage sizes (MB). */
const PG_STORAGE_MB = [32768, 65536, 131072, 262144, 524288, 1048576, 2097152, 4193280, 8388608, 16777216, 33553408];

/** Azure: VNet with delegated subnets, pattern-specific compute, PostgreSQL Flexible Server, Managed Redis, Storage, Service Bus, App Gateway WAF, Front Door. */
export function generateAzure(ctx: IacContext): GeneratedFiles {
  const f = ctx.flags;
  const pattern = ctx.option.pattern.id;
  const serverless = pattern === 'serverless';
  const k8s = pattern === 'kubernetes';
  const paas = pattern === 'container_paas';
  const vm = pattern === 'vm';
  // Application Gateway (WAF_v2 when required) fronts VMs always, and managed platforms when a WAF is needed.
  // AKS uses Application Gateway for Containers instead.
  const appgw = vm || ((paas || serverless) && f.waf);
  const agc = k8s;
  const kms = f.regulated;
  const zones = f.ha ? '["1", "2", "3"]' : 'null';
  const storageMb = PG_STORAGE_MB.find((mb) => mb >= ctx.db.storageGb * 1024) ?? PG_STORAGE_MB[PG_STORAGE_MB.length - 1]!;
  // Hostname the edge (Front Door / App Gateway) forwards to, per pattern.
  const appHost = paas
    ? 'azurerm_container_app.app.ingress[0].fqdn'
    : serverless
      ? 'replace(azurerm_api_management.main.gateway_url, "https://", "")'
      : k8s
        ? 'azurerm_application_load_balancer_frontend.main.fully_qualified_domain_name'
        : null;

  const files: Record<string, string> = {};

  files['versions.tf'] = `
terraform {
  required_version = ">= 1.6"
  required_providers {
    azurerm = {
      source  = "hashicorp/azurerm"
      version = "~> 5.0"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.6"
    }
  }
}
`;

  files['providers.tf'] = `
provider "azurerm" {
  subscription_id    = var.subscription_id
  environment        = ${f.fedramp ? '"usgovernment"' : '"public"'}
  storage_use_azuread = true

  features {
    key_vault {
      purge_soft_delete_on_destroy = false
    }

    resource_group {
      prevent_deletion_if_contains_resources = true
    }
  }
}
`;

  files['variables.tf'] = `
variable "subscription_id" {
  description = "Azure subscription to deploy into."
  type        = string
}

variable "project_name" {
  description = "Prefix for resource names."
  type        = string
  default     = ${str(ctx.name)}
}

variable "location" {
  description = "Primary Azure region."
  type        = string
  default     = ${str(ctx.region)}
}
${f.dr ? `
variable "dr_location" {
  description = "Paired region for the database replica."
  type        = string
  default     = ${str(ctx.drRegion)}
}
` : ''}
variable "vnet_cidr" {
  description = "Address space of the virtual network."
  type        = string
  default     = "10.40.0.0/16"
}
${appgw ? `
variable "tls_certificate_secret_id" {
  description = "Versionless Key Vault secret ID of the TLS certificate served by Application Gateway."
  type        = string
}

variable "tls_certificate_key_vault_id" {
  description = "Resource ID of the Key Vault holding the TLS certificate (Application Gateway is granted read access)."
  type        = string
}
` : ''}${paas ? `
variable "container_image" {
  description = "Application container image."
  type        = string
  default     = "mcr.microsoft.com/k8se/quickstart:latest"
}

variable "min_replicas" {
  description = "Minimum replicas (1 vCPU / 2 GiB each)."
  type        = number
  default     = ${ctx.compute.min}
}

variable "max_replicas" {
  description = "Maximum replicas."
  type        = number
  default     = ${ctx.compute.max}
}
` : ''}${vm || k8s ? `
variable "vm_size" {
  description = "VM size for ${k8s ? 'AKS nodes' : 'application servers'} (2 vCPU / 8 GiB per the proposal)."
  type        = string
  default     = "Standard_D2s_v5"
}

variable "min_size" {
  description = "Minimum ${k8s ? 'nodes' : 'instances'}."
  type        = number
  default     = ${ctx.compute.min}
}

variable "max_size" {
  description = "Maximum ${k8s ? 'nodes' : 'instances'}."
  type        = number
  default     = ${ctx.compute.max}
}
` : ''}${vm ? `
variable "admin_ssh_public_key" {
  description = "SSH public key for break-glass access (password login is disabled)."
  type        = string
}
` : ''}${k8s ? `
variable "kubernetes_version" {
  description = "AKS Kubernetes version (null = latest supported)."
  type        = string
  default     = null
}

variable "api_allowed_cidrs" {
  description = "CIDRs allowed to reach the Kubernetes API server."
  type        = list(string)
  default     = []
}
` : ''}${serverless ? `
variable "publisher_email" {
  description = "Contact email shown on the API Management developer portal."
  type        = string
}
` : ''}${f.cdn && appgw ? `
variable "origin_hostname" {
  description = "Hostname covered by the Application Gateway certificate that Front Door connects to. Defaults to the gateway's Azure DNS name."
  type        = string
  default     = ""
}
` : ''}
variable "db_sku_name" {
  description = "PostgreSQL Flexible Server SKU (${ctx.option.sizing.db.label})."
  type        = string
  default     = ${str(PG_SKU[ctx.db.tier]!)}
}

variable "db_storage_mb" {
  description = "Database storage (must be an allowed Flexible Server size)."
  type        = number
  default     = ${storageMb}
}
${f.cache ? `
variable "redis_sku_name" {
  description = "Azure Managed Redis SKU."
  type        = string
  default     = ${str(REDIS_SKU[ctx.cacheSize - 1]!)}
}
` : ''}
variable "log_retention_days" {
  description = "Log Analytics retention."
  type        = number
  default     = ${Math.max(30, ctx.logRetentionDays)}
}

variable "alert_email" {
  description = "Email address for alerts (leave empty to skip)."
  type        = string
  default     = ""
}
`;

  files['main.tf'] = `
locals {
  name = var.project_name
  # Storage accounts and key vaults need globally unique, mostly alphanumeric names.
  compact = substr(replace(var.project_name, "-", ""), 0, 14)
  tags    = ${strMap(ctx.tags)}
}

data "azurerm_client_config" "current" {}

resource "random_string" "suffix" {
  length  = 6
  special = false
  upper   = false
}

resource "azurerm_resource_group" "main" {
  name     = "rg-\${local.name}"
  location = var.location
  tags     = local.tags
}
`;

  // ---------------------------------------------------------------- network
  const subnets: { name: string; cidr: string; delegation?: [string, string] }[] = [];
  if (paas || serverless) subnets.push({ name: 'app', cidr: '10.40.0.0/23', delegation: ['Microsoft.App/environments', 'Microsoft.App/environments'] });
  if (vm || k8s) subnets.push({ name: 'app', cidr: '10.40.0.0/20' });
  subnets.push({ name: 'db', cidr: '10.40.16.0/24', delegation: ['Microsoft.DBforPostgreSQL/flexibleServers', 'Microsoft.DBforPostgreSQL/flexibleServers'] });
  subnets.push({ name: 'endpoints', cidr: '10.40.17.0/24' });
  if (appgw) subnets.push({ name: 'appgw', cidr: '10.40.18.0/24' });
  if (agc) subnets.push({ name: 'agc', cidr: '10.40.20.0/24', delegation: ['Microsoft.ServiceNetworking/trafficControllers', 'Microsoft.ServiceNetworking/trafficControllers'] });

  files['network.tf'] = `
resource "azurerm_virtual_network" "main" {
  name                = "vnet-\${local.name}"
  location            = azurerm_resource_group.main.location
  resource_group_name = azurerm_resource_group.main.name
  address_space       = [var.vnet_cidr]
  tags                = local.tags
}
${subnets
  .map(
    (s) => `
resource "azurerm_subnet" ${str(s.name)} {
  name                 = "snet-${s.name}"
  resource_group_name  = azurerm_resource_group.main.name
  virtual_network_name = azurerm_virtual_network.main.name
  address_prefixes     = [${str(s.cidr)}]
${s.delegation ? `
  delegation {
    name = "delegation"

    service_delegation {
      name = ${str(s.delegation[1])}
    }
  }
` : ''}}
`,
  )
  .join('')}${f.nat ? `
resource "azurerm_public_ip" "nat" {
  name                = "pip-\${local.name}-nat"
  location            = azurerm_resource_group.main.location
  resource_group_name = azurerm_resource_group.main.name
  allocation_method   = "Static"
  sku                 = "Standard"
  tags                = local.tags
}

resource "azurerm_nat_gateway" "main" {
  name                = "ng-\${local.name}"
  location            = azurerm_resource_group.main.location
  resource_group_name = azurerm_resource_group.main.name
  sku_name            = "Standard"
  tags                = local.tags
}

resource "azurerm_nat_gateway_public_ip_association" "main" {
  nat_gateway_id       = azurerm_nat_gateway.main.id
  public_ip_address_id = azurerm_public_ip.nat.id
}

resource "azurerm_subnet_nat_gateway_association" "app" {
  subnet_id      = azurerm_subnet.app.id
  nat_gateway_id = azurerm_nat_gateway.main.id
}
` : ''}${vm ? `
resource "azurerm_network_security_group" "app" {
  name                = "nsg-\${local.name}-app"
  location            = azurerm_resource_group.main.location
  resource_group_name = azurerm_resource_group.main.name
  tags                = local.tags

  security_rule {
    name                       = "allow-appgw-http"
    priority                   = 100
    direction                  = "Inbound"
    access                     = "Allow"
    protocol                   = "Tcp"
    source_address_prefix      = "10.40.18.0/24"
    source_port_range          = "*"
    destination_address_prefix = "*"
    destination_port_range     = "80"
  }
}

resource "azurerm_subnet_network_security_group_association" "app" {
  subnet_id                 = azurerm_subnet.app.id
  network_security_group_id = azurerm_network_security_group.app.id
}
` : ''}`;

  // Private DNS zones + endpoints for services reached privately.
  const privateLinks: { key: string; zone: string; target: string; sub: string }[] = [];
  if (f.cache) privateLinks.push({ key: 'redis', zone: 'privatelink.redis.azure.net', target: 'azurerm_managed_redis.main.id', sub: 'redisEnterprise' });
  if (kms) {
    privateLinks.push({ key: 'blob', zone: 'privatelink.blob.core.windows.net', target: 'azurerm_storage_account.main.id', sub: 'blob' });
    privateLinks.push({ key: 'vault', zone: 'privatelink.vaultcore.azure.net', target: 'azurerm_key_vault.main.id', sub: 'vault' });
  }
  if (privateLinks.length) {
    files['network.tf'] += `
# Private endpoints keep data-plane traffic on the virtual network.
${privateLinks
  .map(
    (p) => `
resource "azurerm_private_dns_zone" ${str(p.key)} {
  name                = ${str(p.zone)}
  resource_group_name = azurerm_resource_group.main.name
  tags                = local.tags
}

resource "azurerm_private_dns_zone_virtual_network_link" ${str(p.key)} {
  name                  = "link-${p.key}"
  private_dns_zone_id = azurerm_private_dns_zone.${p.key}.id
  virtual_network_id    = azurerm_virtual_network.main.id
}

resource "azurerm_private_endpoint" ${str(p.key)} {
  name                = "pe-\${local.name}-${p.key}"
  location            = azurerm_resource_group.main.location
  resource_group_name = azurerm_resource_group.main.name
  subnet_id           = azurerm_subnet.endpoints.id
  tags                = local.tags

  private_service_connection {
    name                           = "${p.key}"
    private_connection_resource_id = ${p.target}
    subresource_names              = [${str(p.sub)}]
    is_manual_connection           = false
  }

  private_dns_zone_group {
    name                 = "default"
    private_dns_zone_ids = [azurerm_private_dns_zone.${p.key}.id]
  }
}
`,
  )
  .join('')}`;
  }

  // ---------------------------------------------------------------- identity used by the app
  const appIdentity = `
resource "azurerm_user_assigned_identity" "app" {
  name                = "id-\${local.name}-app"
  location            = azurerm_resource_group.main.location
  resource_group_name = azurerm_resource_group.main.name
  tags                = local.tags
}

# Least-privilege data access for the application identity.
resource "azurerm_role_assignment" "app" {
  for_each = {
    secrets = { scope = azurerm_key_vault.main.id, role = "Key Vault Secrets User" }
    blobs   = { scope = azurerm_storage_account.main.id, role = "Storage Blob Data Contributor" }${f.queue ? `
    sb_send = { scope = azurerm_servicebus_namespace.main.id, role = "Azure Service Bus Data Sender" }
    sb_recv = { scope = azurerm_servicebus_namespace.main.id, role = "Azure Service Bus Data Receiver" }` : ''}
  }
  scope                = each.value.scope
  role_definition_name = each.value.role
  principal_id         = azurerm_user_assigned_identity.app.principal_id
}
`;
  const appSettings: [string, string][] = [
    ['DB_HOST', 'azurerm_postgresql_flexible_server.main.fqdn'],
    ['DB_NAME', 'azurerm_postgresql_flexible_server_database.app.name'],
    ['DB_USER', 'azurerm_postgresql_flexible_server.main.administrator_login'],
    ['STORAGE_ACCOUNT', 'azurerm_storage_account.main.name'],
    ['AZURE_CLIENT_ID', 'azurerm_user_assigned_identity.app.client_id'],
    ...(f.cache ? ([['CACHE_HOST', 'azurerm_managed_redis.main.hostname']] as [string, string][]) : []),
    ...(f.queue ? ([['SERVICEBUS_NAMESPACE', 'azurerm_servicebus_namespace.main.name']] as [string, string][]) : []),
  ];

  // ---------------------------------------------------------------- compute
  let compute = '';
  if (paas) {
    compute = `${appIdentity}
resource "azurerm_container_app_environment" "main" {
  name                       = "cae-\${local.name}"
  location                   = azurerm_resource_group.main.location
  resource_group_name        = azurerm_resource_group.main.name
  log_analytics_workspace_id = azurerm_log_analytics_workspace.main.id
  infrastructure_subnet_id   = azurerm_subnet.app.id
  zone_redundancy_enabled    = ${f.ha}
  tags                       = local.tags

  workload_profile {
    name                  = "Consumption"
    workload_profile_type = "Consumption"
  }
}

resource "azurerm_container_app" "app" {
  name                         = "ca-\${local.name}"
  container_app_environment_id = azurerm_container_app_environment.main.id
  resource_group_name          = azurerm_resource_group.main.name
  revision_mode                = "Single"
  workload_profile_name        = "Consumption"
  tags                         = local.tags

  identity {
    type         = "UserAssigned"
    identity_ids = [azurerm_user_assigned_identity.app.id]
  }

  secret {
    name                = "db-password"
    key_vault_secret_id = azurerm_key_vault_secret.db_password.versionless_id
    identity            = azurerm_user_assigned_identity.app.id
  }

  ingress {
    external_enabled = true
    target_port      = 80
    transport        = "auto"

    traffic_weight {
      latest_revision = true
      percentage      = 100
    }
${appgw ? `
    # Only Application Gateway may reach the app directly; everything else is denied.
    ip_security_restriction {
      name             = "allow-application-gateway"
      action           = "Allow"
      ip_address_range = "\${azurerm_public_ip.appgw.ip_address}/32"
    }
` : ''}  }

  template {
    min_replicas = var.min_replicas
    max_replicas = var.max_replicas

    container {
      name   = "app"
      image  = var.container_image
      cpu    = 1.0
      memory = "2Gi"
${appSettings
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
        name        = "DB_PASSWORD"
        secret_name = "db-password"
      }
    }

    http_scale_rule {
      name                = "http"
      concurrent_requests = "50"
    }
  }

  depends_on = [azurerm_role_assignment.app]
}
`;
  } else if (vm) {
    compute = `${appIdentity}
resource "azurerm_linux_virtual_machine_scale_set" "app" {
  name                            = "vmss-\${local.name}"
  location                        = azurerm_resource_group.main.location
  resource_group_name             = azurerm_resource_group.main.name
  sku                             = var.vm_size
  instances                       = var.min_size
  admin_username                  = "azureuser"
  disable_password_authentication = true
  zones                           = ${zones}
  zone_balance                    = ${f.ha}
  upgrade_mode                    = "Manual"
  custom_data                     = filebase64("\${path.module}/scripts/cloud-init.yaml")
  tags                            = local.tags

  admin_ssh_key {
    username   = "azureuser"
    public_key = var.admin_ssh_public_key
  }

  source_image_reference {
    publisher = "Canonical"
    offer     = "ubuntu-24_04-lts"
    sku       = "server"
    version   = "latest"
  }

  os_disk {
    caching              = "ReadWrite"
    storage_account_type = "Premium_LRS"
  }

  identity {
    type         = "UserAssigned"
    identity_ids = [azurerm_user_assigned_identity.app.id]
  }

  network_interface {
    name    = "nic"
    primary = true

    ip_configuration {
      name                                         = "internal"
      primary                                      = true
      subnet_id                                    = azurerm_subnet.app.id
      application_gateway_backend_address_pool_ids = [for p in azurerm_application_gateway.main.backend_address_pool : p.id]
    }
  }

  boot_diagnostics {}

  lifecycle {
    ignore_changes = [instances]
  }
}

resource "azurerm_monitor_autoscale_setting" "app" {
  name                = "autoscale-\${local.name}"
  location            = azurerm_resource_group.main.location
  resource_group_name = azurerm_resource_group.main.name
  target_resource_id  = azurerm_linux_virtual_machine_scale_set.app.id

  profile {
    name = "cpu"

    capacity {
      default = var.min_size
      minimum = var.min_size
      maximum = var.max_size
    }

    rule {
      metric_trigger {
        metric_name        = "Percentage CPU"
        metric_resource_id = azurerm_linux_virtual_machine_scale_set.app.id
        time_grain         = "PT1M"
        statistic          = "Average"
        time_window        = "PT5M"
        time_aggregation   = "Average"
        operator           = "GreaterThan"
        threshold          = 65
      }

      scale_action {
        direction = "Increase"
        type      = "ChangeCount"
        value     = 1
        cooldown  = "PT5M"
      }
    }

    rule {
      metric_trigger {
        metric_name        = "Percentage CPU"
        metric_resource_id = azurerm_linux_virtual_machine_scale_set.app.id
        time_grain         = "PT1M"
        statistic          = "Average"
        time_window        = "PT10M"
        time_aggregation   = "Average"
        operator           = "LessThan"
        threshold          = 30
      }

      scale_action {
        direction = "Decrease"
        type      = "ChangeCount"
        value     = 1
        cooldown  = "PT10M"
      }
    }
  }
}
`;
    files['scripts/cloud-init.yaml'] = `#cloud-config
# Placeholder bootstrap: replace with your application install (or use a custom image).
package_update: true
packages:
  - nginx
runcmd:
  - systemctl enable --now nginx
`;
  } else if (k8s) {
    compute = `${appIdentity}
resource "azurerm_kubernetes_cluster" "main" {
  name                      = "aks-\${local.name}"
  location                  = azurerm_resource_group.main.location
  resource_group_name       = azurerm_resource_group.main.name
  dns_prefix                = local.name
  kubernetes_version        = var.kubernetes_version
  sku_tier                  = "Standard"
  automatic_upgrade_channel = "patch"
  node_os_upgrade_channel   = "NodeImage"
  oidc_issuer_enabled       = true
  workload_identity_enabled = true
  azure_policy_enabled      = true
  local_account_disabled    = true
  tags                      = local.tags

  default_node_pool {
    name                        = "system"
    vm_size                     = var.vm_size
    vnet_subnet_id              = azurerm_subnet.app.id
    auto_scaling_enabled        = true
    min_count                   = var.min_size
    max_count                   = var.max_size
    zones                       = ${zones}
    temporary_name_for_rotation = "systemtmp"

    upgrade_settings {
      max_surge = "33%"
    }
  }

  # Fixed node pools sized from the proposal (no automatic node provisioning).
  node_provisioning_profile {
    mode = "Manual"
  }

  identity {
    type = "SystemAssigned"
  }

  azure_active_directory_role_based_access_control {
    azure_rbac_enabled = true
    tenant_id          = data.azurerm_client_config.current.tenant_id
  }

  api_server_access_profile {
    authorized_ip_ranges = var.api_allowed_cidrs
  }

  network_profile {
    network_plugin      = "azure"
    network_plugin_mode = "overlay"
    network_data_plane  = "cilium"
    network_policy      = "cilium"
    outbound_type       = ${f.nat ? '"userAssignedNATGateway"' : '"loadBalancer"'}
  }

  oms_agent {
    log_analytics_workspace_id      = azurerm_log_analytics_workspace.main.id
    msi_auth_for_monitoring_enabled = true
  }

  key_vault_secrets_provider {
    secret_rotation_enabled = true
  }
${kms ? `
  microsoft_defender {
    log_analytics_workspace_id = azurerm_log_analytics_workspace.main.id
  }
` : ''}${f.nat ? '\n  depends_on = [azurerm_subnet_nat_gateway_association.app]\n' : ''}}

# Workload identity: Kubernetes service account app/app acts as the application identity.
resource "azurerm_federated_identity_credential" "app" {
  name                      = "aks-app"
  user_assigned_identity_id = azurerm_user_assigned_identity.app.id
  issuer                    = azurerm_kubernetes_cluster.main.oidc_issuer_url
  subject                   = "system:serviceaccount:app:app"
  audience                  = ["api://AzureADTokenExchange"]
}

# Application Gateway for Containers: managed L7 ingress driven by Gateway API resources in the cluster.
resource "azurerm_application_load_balancer" "main" {
  name                = "agc-\${local.name}"
  location            = azurerm_resource_group.main.location
  resource_group_name = azurerm_resource_group.main.name
  tags                = local.tags
}

resource "azurerm_application_load_balancer_subnet_association" "main" {
  name                         = "agc-subnet"
  application_load_balancer_id = azurerm_application_load_balancer.main.id
  subnet_id                    = azurerm_subnet.agc.id
}

resource "azurerm_application_load_balancer_frontend" "main" {
  name                         = "public"
  application_load_balancer_id = azurerm_application_load_balancer.main.id
}
${f.waf ? `
resource "azurerm_application_load_balancer_security_policy" "waf" {
  name                               = "waf"
  location                           = azurerm_resource_group.main.location
  application_load_balancer_id       = azurerm_application_load_balancer.main.id
  web_application_firewall_policy_id = azurerm_web_application_firewall_policy.main.id
}
` : ''}`;
  } else {
    compute = `${appIdentity}
resource "azurerm_storage_container" "function_packages" {
  name                  = "function-packages"
  storage_account_id    = azurerm_storage_account.main.id
  container_access_type = "private"
}

resource "azurerm_service_plan" "functions" {
  name                = "asp-\${local.name}"
  location            = azurerm_resource_group.main.location
  resource_group_name = azurerm_resource_group.main.name
  os_type             = "Linux"
  sku_name            = "FC1"
  tags                = local.tags
}

resource "azurerm_role_assignment" "function_packages" {
  scope                = azurerm_storage_account.main.id
  role_definition_name = "Storage Blob Data Owner"
  principal_id         = azurerm_user_assigned_identity.app.principal_id
}

resource "azurerm_function_app_flex_consumption" "api" {
  name                              = "func-\${local.name}-\${random_string.suffix.result}"
  location                          = azurerm_resource_group.main.location
  resource_group_name               = azurerm_resource_group.main.name
  service_plan_id                   = azurerm_service_plan.functions.id
  runtime_name                      = "node"
  runtime_version                   = "22"
  instance_memory_in_mb             = 2048
  maximum_instance_count            = ${Math.max(40, ctx.compute.max * 10)}
  storage_container_type            = "blobContainer"
  storage_container_endpoint        = "\${azurerm_storage_account.main.primary_blob_endpoint}\${azurerm_storage_container.function_packages.name}"
  storage_authentication_type       = "UserAssignedIdentity"
  storage_user_assigned_identity_id = azurerm_user_assigned_identity.app.id
  virtual_network_subnet_id         = azurerm_subnet.app.id
  https_only                        = true
  tags                              = local.tags

  identity {
    type         = "UserAssigned"
    identity_ids = [azurerm_user_assigned_identity.app.id]
  }

  app_settings = {
${appSettings.map(([k, v]) => `    ${k} = ${v}`).join('\n')}
    DB_PASSWORD = "@Microsoft.KeyVault(SecretUri=\${azurerm_key_vault_secret.db_password.versionless_id})"
  }

  site_config {
    application_insights_connection_string = azurerm_application_insights.main.connection_string
  }

  depends_on = [azurerm_role_assignment.function_packages]
}

resource "azurerm_api_management" "main" {
  name                = "apim-\${local.name}-\${random_string.suffix.result}"
  location            = azurerm_resource_group.main.location
  resource_group_name = azurerm_resource_group.main.name
  publisher_name      = ${str(ctx.req.consultant.company || ctx.req.project.client)}
  publisher_email     = var.publisher_email
  sku_name            = "Consumption_0"
  tags                = local.tags
}

resource "azurerm_api_management_api" "app" {
  name                  = "app"
  resource_group_name   = azurerm_resource_group.main.name
  api_management_name   = azurerm_api_management.main.name
  revision              = "1"
  display_name          = ${str(ctx.req.project.name)}
  path                  = "api"
  protocols             = ["https"]
  service_url           = "https://\${azurerm_function_app_flex_consumption.api.default_hostname}/api"
  subscription_required = false
}

resource "azurerm_api_management_api_operation" "all" {
  for_each            = toset(["GET", "POST", "PUT", "PATCH", "DELETE"])
  operation_id        = lower(each.value)
  api_name            = azurerm_api_management_api.app.name
  api_management_name = azurerm_api_management.main.name
  resource_group_name = azurerm_resource_group.main.name
  display_name        = "\${each.value} /*"
  method              = each.value
  url_template        = "/*"
}
`;
  }

  // Application Gateway (+ WAF policy) in front of the workload.
  if (appgw) {
    const fqdnBackend = !vm;
    compute += `
resource "azurerm_public_ip" "appgw" {
  name                = "pip-\${local.name}-appgw"
  location            = azurerm_resource_group.main.location
  resource_group_name = azurerm_resource_group.main.name
  allocation_method   = "Static"
  sku                 = "Standard"
  zones               = ${zones}
  domain_name_label   = "\${local.name}-\${random_string.suffix.result}"
  tags                = local.tags
}

resource "azurerm_user_assigned_identity" "appgw" {
  name                = "id-\${local.name}-appgw"
  location            = azurerm_resource_group.main.location
  resource_group_name = azurerm_resource_group.main.name
  tags                = local.tags
}

# Lets Application Gateway read the TLS certificate from Key Vault.
resource "azurerm_role_assignment" "appgw_certificate" {
  scope                = var.tls_certificate_key_vault_id
  role_definition_name = "Key Vault Secrets User"
  principal_id         = azurerm_user_assigned_identity.appgw.principal_id
}

resource "azurerm_application_gateway" "main" {
  name                = "agw-\${local.name}"
  location            = azurerm_resource_group.main.location
  resource_group_name = azurerm_resource_group.main.name
  zones               = ${zones}
  firewall_policy_id  = ${f.waf ? 'azurerm_web_application_firewall_policy.main.id' : 'null'}
  tags                = local.tags

  sku {
    name = ${f.waf ? '"WAF_v2"' : '"Standard_v2"'}
    tier = ${f.waf ? '"WAF_v2"' : '"Standard_v2"'}
  }

  autoscale_configuration {
    min_capacity = ${f.ha ? 2 : 1}
    max_capacity = 10
  }

  identity {
    type         = "UserAssigned"
    identity_ids = [azurerm_user_assigned_identity.appgw.id]
  }

  gateway_ip_configuration {
    name      = "gateway"
    subnet_id = azurerm_subnet.appgw.id
  }

  frontend_ip_configuration {
    name                 = "public"
    public_ip_address_id = azurerm_public_ip.appgw.id
  }

  frontend_port {
    name = "https"
    port = 443
  }

  frontend_port {
    name = "http"
    port = 80
  }

  ssl_certificate {
    name                = "tls"
    key_vault_secret_id = var.tls_certificate_secret_id
  }

  ssl_policy {
    policy_type = "Predefined"
    policy_name = "AppGwSslPolicy20220101S"
  }

  backend_address_pool {
    name  = "app"
${fqdnBackend ? `    fqdns = [${appHost}]\n` : ''}  }

  probe {
    name                                      = "app"
    protocol                                  = ${fqdnBackend ? '"Https"' : '"Http"'}
    path                                      = "/"
    interval                                  = 30
    timeout                                   = 10
    unhealthy_threshold                       = 3
${fqdnBackend ? '    pick_host_name_from_backend_http_settings = true\n' : '    host                                      = "127.0.0.1"\n'}  }

  backend_http_settings {
    name                                = "app"
    protocol                            = ${fqdnBackend ? '"Https"' : '"Http"'}
    port                                = ${fqdnBackend ? 443 : 80}
    cookie_based_affinity               = "Disabled"
    request_timeout                     = 30
    probe_name                          = "app"
${fqdnBackend ? '    pick_host_name_from_backend_address = true\n' : ''}  }

  http_listener {
    name                           = "https"
    frontend_ip_configuration_name = "public"
    frontend_port_name             = "https"
    protocol                       = "Https"
    ssl_certificate_name           = "tls"
  }

  http_listener {
    name                           = "http"
    frontend_ip_configuration_name = "public"
    frontend_port_name             = "http"
    protocol                       = "Http"
  }

  request_routing_rule {
    name                       = "https"
    rule_type                  = "Basic"
    priority                   = 100
    http_listener_name         = "https"
    backend_address_pool_name  = "app"
    backend_http_settings_name = "app"
  }

  redirect_configuration {
    name                 = "http-to-https"
    redirect_type        = "Permanent"
    target_listener_name = "https"
    include_path         = true
    include_query_string = true
  }

  request_routing_rule {
    name                        = "http-redirect"
    rule_type                   = "Basic"
    priority                    = 200
    http_listener_name          = "http"
    redirect_configuration_name = "http-to-https"
  }

  depends_on = [azurerm_role_assignment.appgw_certificate]
}
`;
  }
  files['compute.tf'] = compute;

  // ---------------------------------------------------------------- data
  files['data.tf'] = `
resource "azurerm_private_dns_zone" "postgres" {
  name                = "\${local.name}.private.postgres.database.azure.com"
  resource_group_name = azurerm_resource_group.main.name
  tags                = local.tags
}

resource "azurerm_private_dns_zone_virtual_network_link" "postgres" {
  name                  = "link-postgres"
  private_dns_zone_id = azurerm_private_dns_zone.postgres.id
  virtual_network_id    = azurerm_virtual_network.main.id
}

resource "random_password" "db" {
  length  = 32
  special = false
}

resource "azurerm_postgresql_flexible_server" "main" {
  name                          = "psql-\${local.name}-\${random_string.suffix.result}"
  location                      = azurerm_resource_group.main.location
  resource_group_name           = azurerm_resource_group.main.name
  version                       = "17"
  sku_name                      = var.db_sku_name
  storage_mb                    = var.db_storage_mb
  auto_grow_enabled             = true
  backup_retention_days         = ${ctx.db.backupDays}
  geo_redundant_backup_enabled  = ${f.dr}
  delegated_subnet_id           = azurerm_subnet.db.id
  private_dns_zone_id           = azurerm_private_dns_zone.postgres.id
  public_network_access_enabled = false
  administrator_login           = "app_admin"
  administrator_password        = random_password.db.result
  zone                          = "1"
  tags                          = local.tags

  authentication {
    active_directory_auth_enabled = true
    password_auth_enabled         = true
    tenant_id                     = data.azurerm_client_config.current.tenant_id
  }
${f.dbHa ? `
  high_availability {
    mode                      = "ZoneRedundant"
    standby_availability_zone = "2"
  }
` : ''}${kms ? `
  identity {
    type         = "UserAssigned"
    identity_ids = [azurerm_user_assigned_identity.data_encryption.id]
  }

  customer_managed_key {
    key_vault_key_id                  = azurerm_key_vault_key.data.versionless_id
    primary_user_assigned_identity_id = azurerm_user_assigned_identity.data_encryption.id
  }
` : ''}
  depends_on = [azurerm_private_dns_zone_virtual_network_link.postgres${kms ? ', azurerm_role_assignment.data_encryption' : ''}]
}

resource "azurerm_postgresql_flexible_server_database" "app" {
  name      = "app"
  server_id = azurerm_postgresql_flexible_server.main.id
}
${f.cache ? `
resource "azurerm_managed_redis" "main" {
  name                      = "redis-\${local.name}-\${random_string.suffix.result}"
  location                  = azurerm_resource_group.main.location
  resource_group_name       = azurerm_resource_group.main.name
  sku_name                  = var.redis_sku_name
  high_availability_enabled = ${f.cacheHa}
  public_network_access     = "Disabled"
  tags                      = local.tags

  default_database {
    eviction_policy                    = "VolatileLRU"
    access_keys_authentication_enabled = false
  }
}
` : ''}
resource "azurerm_storage_account" "main" {
  name                              = "st\${local.compact}\${random_string.suffix.result}"
  location                          = azurerm_resource_group.main.location
  resource_group_name               = azurerm_resource_group.main.name
  account_tier                      = "Standard"
  account_replication_type          = ${f.ha ? '"ZRS"' : '"LRS"'}
  min_tls_version                   = "TLS1_2"
  https_traffic_only_enabled        = true
  shared_access_key_enabled         = false
  allow_nested_items_to_be_public   = false
  public_network_access             = ${kms ? '"Disabled"' : '"Enabled"'}
  infrastructure_encryption_enabled = ${kms}
  tags                              = local.tags

  blob_properties {
    versioning_enabled = true

    delete_retention_policy {
      days = 14
    }

    container_delete_retention_policy {
      days = 14
    }
  }
${kms ? `
  identity {
    type         = "UserAssigned"
    identity_ids = [azurerm_user_assigned_identity.data_encryption.id]
  }

  customer_managed_key {
    key_vault_key_id          = azurerm_key_vault_key.data.versionless_id
    user_assigned_identity_id = azurerm_user_assigned_identity.data_encryption.id
  }
` : ''}}

resource "azurerm_storage_container" "assets" {
  name                  = "assets"
  storage_account_id    = azurerm_storage_account.main.id
  container_access_type = "private"
}
${f.queue ? `
resource "azurerm_servicebus_namespace" "main" {
  name                = "sb-\${local.name}-\${random_string.suffix.result}"
  location            = azurerm_resource_group.main.location
  resource_group_name = azurerm_resource_group.main.name
  sku                 = "Standard"
  local_auth_enabled  = false
  minimum_tls_version = "1.2"
  tags                = local.tags
}

resource "azurerm_servicebus_queue" "jobs" {
  name                                 = "jobs"
  namespace_id                         = azurerm_servicebus_namespace.main.id
  max_delivery_count                   = 5
  dead_lettering_on_message_expiration = true
}
` : ''}`;

  // ---------------------------------------------------------------- edge
  let edge = '';
  if (f.waf) {
    edge += `
resource "azurerm_web_application_firewall_policy" "main" {
  name                = "waf-\${local.name}"
  location            = azurerm_resource_group.main.location
  resource_group_name = azurerm_resource_group.main.name
  tags                = local.tags

  policy_settings {
    enabled            = true
    mode               = "Prevention"
    request_body_check = true
  }

  managed_rules {
    managed_rule_set {
      type    = "Microsoft_DefaultRuleSet"
      version = "2.1"
    }

    managed_rule_set {
      type    = "Microsoft_BotManagerRuleSet"
      version = "1.1"
    }
  }

  custom_rules {
    name                 = "RateLimitPerClientIp"
    priority             = 10
    rule_type            = "RateLimitRule"
    rate_limit_duration  = "FiveMins"
    rate_limit_threshold = 2000
    group_rate_limit_by  = "ClientAddr"
    action               = "Block"

    match_conditions {
      operator           = "IPMatch"
      negation_condition = true
      match_values       = ["255.255.255.255/32"]

      match_variables {
        variable_name = "RemoteAddr"
      }
    }
  }
}
`;
  }
  if (f.cdn) {
    const origin = appgw
      ? f.cdn
        ? 'coalesce(var.origin_hostname, azurerm_public_ip.appgw.fqdn)'
        : 'azurerm_public_ip.appgw.fqdn'
      : appHost!;
    edge += `
resource "azurerm_cdn_frontdoor_profile" "main" {
  name                = "afd-\${local.name}"
  resource_group_name = azurerm_resource_group.main.name
  sku_name            = "Standard_AzureFrontDoor"
  tags                = local.tags
}

resource "azurerm_cdn_frontdoor_endpoint" "main" {
  name                     = "\${local.name}-\${random_string.suffix.result}"
  cdn_frontdoor_profile_id = azurerm_cdn_frontdoor_profile.main.id
  tags                     = local.tags
}

resource "azurerm_cdn_frontdoor_origin_group" "app" {
  name                     = "app"
  cdn_frontdoor_profile_id = azurerm_cdn_frontdoor_profile.main.id

  load_balancing {
    sample_size                 = 4
    successful_samples_required = 3
  }

  health_probe {
    protocol            = "Https"
    path                = "/"
    request_type        = "HEAD"
    interval_in_seconds = 60
  }
}

resource "azurerm_cdn_frontdoor_origin" "app" {
  name                           = "app"
  cdn_frontdoor_origin_group_id  = azurerm_cdn_frontdoor_origin_group.app.id
  enabled                        = true
  host_name                      = ${origin}
  origin_host_header             = ${origin}
  certificate_name_check_enabled = true
  https_port                     = 443
  http_port                      = 80
}

resource "azurerm_cdn_frontdoor_route" "app" {
  name                          = "app"
  cdn_frontdoor_endpoint_id     = azurerm_cdn_frontdoor_endpoint.main.id
  cdn_frontdoor_origin_group_id = azurerm_cdn_frontdoor_origin_group.app.id
  cdn_frontdoor_origin_ids      = [azurerm_cdn_frontdoor_origin.app.id]
  patterns_to_match             = ["/*"]
  supported_protocols           = ["Http", "Https"]
  https_redirect_enabled        = true
  forwarding_protocol           = "HttpsOnly"
  link_to_default_domain        = true

  cache {
    query_string_caching_behavior = "UseQueryString"
    compression_enabled           = true
    content_types_to_compress     = ["text/html", "text/css", "application/javascript", "application/json", "image/svg+xml"]
  }
}
`;
  }
  files['edge.tf'] = edge;

  // ---------------------------------------------------------------- security
  files['security.tf'] = `
resource "azurerm_key_vault" "main" {
  name                          = "kv-\${local.compact}-\${random_string.suffix.result}"
  location                      = azurerm_resource_group.main.location
  resource_group_name           = azurerm_resource_group.main.name
  tenant_id                     = data.azurerm_client_config.current.tenant_id
  sku_name                      = ${kms ? '"premium"' : '"standard"'}
  rbac_authorization_enabled    = true
  purge_protection_enabled      = true
  soft_delete_retention_days    = ${kms ? 90 : 7}
  public_network_access_enabled = true
  tags                          = local.tags
}

# The identity running Terraform manages secrets${kms ? ' and keys' : ''} in the vault.
resource "azurerm_role_assignment" "deployer_secrets" {
  scope                = azurerm_key_vault.main.id
  role_definition_name = ${kms ? '"Key Vault Administrator"' : '"Key Vault Secrets Officer"'}
  principal_id         = data.azurerm_client_config.current.object_id
}

resource "azurerm_key_vault_secret" "db_password" {
  name         = "db-password"
  value        = random_password.db.result
  key_vault_id = azurerm_key_vault.main.id

  depends_on = [azurerm_role_assignment.deployer_secrets]
}
${kms ? `
# Customer-managed key for PostgreSQL and Storage.
resource "azurerm_key_vault_key" "data" {
  name         = "data-encryption"
  key_vault_id = azurerm_key_vault.main.id
  key_type     = "RSA-HSM"
  key_size     = 3072
  key_opts     = ["wrapKey", "unwrapKey"]

  rotation_policy {
    expire_after         = "P2Y"
    notify_before_expiry = "P30D"

    automatic {
      time_before_expiry = "P60D"
    }
  }

  depends_on = [azurerm_role_assignment.deployer_secrets]
}

resource "azurerm_user_assigned_identity" "data_encryption" {
  name                = "id-\${local.name}-cmk"
  location            = azurerm_resource_group.main.location
  resource_group_name = azurerm_resource_group.main.name
  tags                = local.tags
}

resource "azurerm_role_assignment" "data_encryption" {
  scope                = azurerm_key_vault.main.id
  role_definition_name = "Key Vault Crypto Service Encryption User"
  principal_id         = azurerm_user_assigned_identity.data_encryption.principal_id
}
` : ''}
# Microsoft Defender for Cloud plans for the services in this design (subscription-wide).
resource "azurerm_security_center_subscription_pricing" "plans" {
  for_each      = toset(${JSON.stringify([...(vm ? ['VirtualMachines'] : []), ...(k8s ? ['Containers'] : []), 'OpenSourceRelationalDatabases', 'StorageAccounts', 'KeyVaults', ...(serverless ? ['Api'] : [])]).replace(/","/g, '", "')})
  tier          = "Standard"
  resource_type = each.value
}
`;

  // ---------------------------------------------------------------- observability
  files['observability.tf'] = `
resource "azurerm_log_analytics_workspace" "main" {
  name                = "log-\${local.name}"
  location            = azurerm_resource_group.main.location
  resource_group_name = azurerm_resource_group.main.name
  sku                 = "PerGB2018"
  retention_in_days   = var.log_retention_days
  tags                = local.tags
}
${serverless ? `
resource "azurerm_application_insights" "main" {
  name                = "appi-\${local.name}"
  location            = azurerm_resource_group.main.location
  resource_group_name = azurerm_resource_group.main.name
  workspace_id        = azurerm_log_analytics_workspace.main.id
  application_type    = "Node.JS"
  tags                = local.tags
}
` : ''}
resource "azurerm_monitor_action_group" "ops" {
  name                = "ag-\${local.name}"
  resource_group_name = azurerm_resource_group.main.name
  short_name          = "ops"
  tags                = local.tags

  dynamic "email_receiver" {
    for_each = var.alert_email == "" ? [] : [var.alert_email]
    content {
      name                    = "ops"
      email_address           = email_receiver.value
      use_common_alert_schema = true
    }
  }
}

resource "azurerm_monitor_metric_alert" "db_cpu" {
  name                = "\${local.name}-db-cpu"
  resource_group_name = azurerm_resource_group.main.name
  scopes              = [azurerm_postgresql_flexible_server.main.id]
  description         = "Database CPU above 80%"
  severity            = 2
  tags                = local.tags

  criteria {
    metric_namespace = "Microsoft.DBforPostgreSQL/flexibleServers"
    metric_name      = "cpu_percent"
    aggregation      = "Average"
    operator         = "GreaterThan"
    threshold        = 80
  }

  action {
    action_group_id = azurerm_monitor_action_group.ops.id
  }
}

# Audit and security logs for the key vault${appgw ? ' and Application Gateway' : ''}.
resource "azurerm_monitor_diagnostic_setting" "key_vault" {
  name                       = "to-log-analytics"
  target_resource_id         = azurerm_key_vault.main.id
  log_analytics_workspace_id = azurerm_log_analytics_workspace.main.id

  enabled_log {
    category_group = "allLogs"
  }
}
${appgw ? `
resource "azurerm_monitor_diagnostic_setting" "appgw" {
  name                       = "to-log-analytics"
  target_resource_id         = azurerm_application_gateway.main.id
  log_analytics_workspace_id = azurerm_log_analytics_workspace.main.id

  enabled_log {
    category_group = "allLogs"
  }
}
` : ''}`;

  // ---------------------------------------------------------------- DR
  if (f.dr) {
    files['dr.tf'] = `
# Warm standby: a cross-region read replica of the database in the paired region, with its own
# delegated subnet linked to the same private DNS zone.
resource "azurerm_virtual_network" "dr" {
  name                = "vnet-\${local.name}-dr"
  location            = var.dr_location
  resource_group_name = azurerm_resource_group.main.name
  address_space       = ["10.41.0.0/16"]
  tags                = local.tags
}

resource "azurerm_subnet" "dr_db" {
  name                 = "snet-db"
  resource_group_name  = azurerm_resource_group.main.name
  virtual_network_name = azurerm_virtual_network.dr.name
  address_prefixes     = ["10.41.16.0/24"]

  delegation {
    name = "delegation"

    service_delegation {
      name = "Microsoft.DBforPostgreSQL/flexibleServers"
    }
  }
}

resource "azurerm_private_dns_zone_virtual_network_link" "postgres_dr" {
  name                  = "link-postgres-dr"
  private_dns_zone_id = azurerm_private_dns_zone.postgres.id
  virtual_network_id    = azurerm_virtual_network.dr.id
}

resource "azurerm_postgresql_flexible_server" "replica" {
  name                          = "psql-\${local.name}-dr-\${random_string.suffix.result}"
  location                      = var.dr_location
  resource_group_name           = azurerm_resource_group.main.name
  create_mode                   = "Replica"
  source_server_id              = azurerm_postgresql_flexible_server.main.id
  version                       = "17"
  sku_name                      = var.db_sku_name
  storage_mb                    = var.db_storage_mb
  delegated_subnet_id           = azurerm_subnet.dr_db.id
  private_dns_zone_id           = azurerm_private_dns_zone.postgres.id
  public_network_access_enabled = false
  tags                          = local.tags

  depends_on = [azurerm_private_dns_zone_virtual_network_link.postgres_dr]
}
`;
  }

  // ---------------------------------------------------------------- outputs
  const outputs: [string, string, string][] = [['resource_group', 'azurerm_resource_group.main.name', 'Resource group containing the deployment.']];
  if (appgw) outputs.push(['application_gateway_fqdn', 'azurerm_public_ip.appgw.fqdn', 'Public DNS name of Application Gateway.']);
  if (f.cdn) outputs.push(['front_door_hostname', 'azurerm_cdn_frontdoor_endpoint.main.host_name', 'Front Door endpoint hostname.']);
  if (paas) outputs.push(['container_app_fqdn', 'azurerm_container_app.app.ingress[0].fqdn', 'Container App hostname.']);
  if (serverless) {
    outputs.push(['api_gateway_url', 'azurerm_api_management.main.gateway_url', 'API Management gateway URL.']);
    outputs.push(['function_app_name', 'azurerm_function_app_flex_consumption.api.name', 'Deploy code with `func azure functionapp publish <name>`.']);
  }
  if (k8s) {
    outputs.push(['aks_cluster_name', 'azurerm_kubernetes_cluster.main.name', 'AKS cluster (az aks get-credentials ...).']);
    outputs.push(['agc_frontend_fqdn', 'azurerm_application_load_balancer_frontend.main.fully_qualified_domain_name', 'Application Gateway for Containers frontend.']);
    outputs.push(['app_identity_client_id', 'azurerm_user_assigned_identity.app.client_id', 'Annotate service account app/app with azure.workload.identity/client-id.']);
  }
  outputs.push(['database_fqdn', 'azurerm_postgresql_flexible_server.main.fqdn', 'PostgreSQL private hostname.']);
  outputs.push(['key_vault_uri', 'azurerm_key_vault.main.vault_uri', 'Key Vault holding application secrets.']);
  if (f.cache) outputs.push(['redis_hostname', 'azurerm_managed_redis.main.hostname', 'Azure Managed Redis hostname (private endpoint).']);
  outputs.push(['storage_account', 'azurerm_storage_account.main.name', 'Storage account for documents, media and static assets.']);
  if (f.queue) outputs.push(['servicebus_namespace', 'azurerm_servicebus_namespace.main.name', 'Service Bus namespace (queue: jobs).']);
  if (f.dr) outputs.push(['dr_replica_fqdn', 'azurerm_postgresql_flexible_server.replica.fqdn', 'Cross-region replica (promote during failover).']);
  files['outputs.tf'] = outputs
    .map(([n, v, d]) => `output "${n}" {\n  description = ${str(d)}\n  value       = ${v}\n}\n`)
    .join('\n');

  files['terraform.tfvars.example'] = [
    'subscription_id = "00000000-0000-0000-0000-000000000000"',
    `location = ${str(ctx.region)}`,
    appgw ? 'tls_certificate_secret_id = "https://VAULT.vault.azure.net/secrets/CERT"' : '',
    appgw ? 'tls_certificate_key_vault_id = "/subscriptions/SUB/resourceGroups/RG/providers/Microsoft.KeyVault/vaults/VAULT"' : '',
    vm ? 'admin_ssh_public_key = "ssh-ed25519 AAAA... ops@example.com"' : '',
    serverless ? 'publisher_email = "api@example.com"' : '',
    paas ? 'container_image = "REGISTRY.azurecr.io/app:1.0.0"' : '',
    'alert_email = "ops@example.com"',
  ]
    .filter(Boolean)
    .join('\n')
    .concat('\n');

  const mapping = [
    { component: 'Networking', resources: `VNet with delegated subnets${f.nat ? ', NAT Gateway' : ''}${privateLinks.length ? `, private endpoints (${privateLinks.map((p) => p.key).join(', ')})` : ''}` },
    {
      component: 'Compute',
      resources: paas
        ? `Container Apps environment (VNet-integrated${f.ha ? ', zone-redundant' : ''}) and app (${ctx.compute.min}–${ctx.compute.max} replicas)`
        : vm
          ? `Linux VM Scale Set (Ubuntu 24.04, SSH-key only${f.ha ? ', zone-balanced' : ''}) with CPU autoscale (${ctx.compute.min}–${ctx.compute.max})`
          : k8s
            ? `AKS Standard tier (Azure CNI Overlay + Cilium, Entra ID RBAC, workload identity, Azure Policy), autoscaled pool (${ctx.compute.min}–${ctx.compute.max})`
            : 'Function App on Flex Consumption (Node.js 22, VNet-integrated) behind API Management (Consumption)',
    },
    ...(appgw ? [{ component: 'Ingress', resources: `Application Gateway ${f.waf ? 'WAF_v2' : 'Standard_v2'} with Key Vault TLS certificate and HTTP→HTTPS redirect` }] : []),
    ...(agc ? [{ component: 'Ingress', resources: 'Application Gateway for Containers (frontend + subnet association)' }] : []),
    { component: 'Database', resources: `PostgreSQL Flexible Server 17${f.dbHa ? ' (zone-redundant HA)' : ''}, private access, Entra ID auth${kms ? ', customer-managed key' : ''}` },
    ...(f.cache ? [{ component: 'Cache', resources: `Azure Managed Redis (${f.cacheHa ? 'HA' : 'single node'}, private endpoint, Entra ID auth)` }] : []),
    { component: 'Object storage', resources: `Storage account (${f.ha ? 'ZRS' : 'LRS'}, Entra ID only, versioning, soft delete)` },
    ...(f.queue ? [{ component: 'Queue', resources: 'Service Bus namespace and queue with dead-lettering' }] : []),
    ...(f.cdn ? [{ component: 'CDN', resources: 'Azure Front Door Standard (endpoint, origin group, route with caching)' }] : []),
    ...(f.waf ? [{ component: 'WAF', resources: 'WAF policy (Microsoft Default Rule Set 2.1, Bot Manager, per-IP rate limit)' }] : []),
    { component: 'Security', resources: `Key Vault (RBAC, purge protection)${kms ? ', HSM-backed key with rotation' : ''}, Defender for Cloud plans, least-privilege managed identity` },
    { component: 'Operations', resources: 'Log Analytics workspace, diagnostic settings, action group, PostgreSQL CPU alert' },
    ...(f.dr ? [{ component: 'Disaster recovery', resources: `PostgreSQL read replica in ${ctx.drRegion} with its own delegated subnet` }] : []),
  ];

  const notes: string[] = [];
  if (appgw) notes.push('Application Gateway serves a TLS certificate from an existing Key Vault (`tls_certificate_secret_id`); its managed identity is granted read access to that vault.');
  if (k8s) notes.push('Install the ALB Controller in the cluster and create Gateway API resources that reference the Application Gateway for Containers frontend; annotate service account `app/app` with the output client ID for workload identity.');
  if (serverless) notes.push('Terraform creates the Function App; deploy code with `func azure functionapp publish <function_app_name>` or your CI pipeline.');
  if (f.cdn && appgw) notes.push('Front Door validates the origin certificate, so set `origin_hostname` to a hostname covered by the Application Gateway certificate.');
  if (kms) notes.push('Storage and Key Vault are reached through private endpoints; run Terraform from a network with access to the VNet (or temporarily allow your IP) for data-plane operations.');
  notes.push('Defender for Cloud plans apply to the whole subscription — remove them if they are managed centrally.');
  notes.push('The generated database password is stored in Terraform state and Key Vault — use an encrypted remote backend.');

  return {
    files,
    prerequisites: ['`az login` with Owner (or Contributor + User Access Administrator) on the subscription'],
    requiredInputs: [
      { name: 'subscription_id', description: 'Target Azure subscription ID' },
      ...(appgw
        ? [
            { name: 'tls_certificate_secret_id', description: 'Key Vault secret ID of the TLS certificate' },
            { name: 'tls_certificate_key_vault_id', description: 'Resource ID of that Key Vault' },
          ]
        : []),
      ...(vm ? [{ name: 'admin_ssh_public_key', description: 'SSH public key for break-glass access' }] : []),
      ...(serverless ? [{ name: 'publisher_email', description: 'API Management publisher contact' }] : []),
    ],
    mapping,
    notes,
  };
}
