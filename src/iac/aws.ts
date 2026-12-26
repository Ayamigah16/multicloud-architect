import type { IacContext } from './context';
import { str, strMap } from './hcl';
import type { GeneratedFiles } from './index';

const DB_CLASS = ['db.m7g.large', 'db.m7g.xlarge', 'db.m7g.2xlarge', 'db.m7g.4xlarge'];
const CACHE_NODE = ['cache.m7g.large', 'cache.m7g.xlarge'];

/** AWS: VPC across zones, pattern-specific compute, RDS, ElastiCache, S3, SQS, CloudFront, WAF. */
export function generateAws(ctx: IacContext): GeneratedFiles {
  const f = ctx.flags;
  const pattern = ctx.option.pattern.id;
  const serverless = pattern === 'serverless';
  const k8s = pattern === 'kubernetes';
  const paas = pattern === 'container_paas';
  const vm = pattern === 'vm';
  // ALB fronts VMs and Fargate; EKS gets ALBs from the AWS Load Balancer Controller; Lambda uses API Gateway.
  const alb = vm || paas;
  // WAF cannot attach to API Gateway HTTP APIs, so serverless + WAF is fronted by CloudFront.
  const cloudfront = f.cdn || (serverless && f.waf);
  const wafScope = cloudfront ? 'CLOUDFRONT' : 'REGIONAL';
  // Fargate tasks in private subnets need NAT to pull images; without NAT they run in public subnets.
  const paasPublic = paas && !f.nat;
  const kms = f.regulated;
  const kmsArn = kms ? 'aws_kms_key.main.arn' : 'null';
  const azCount = k8s && ctx.req.scale.availabilityTarget >= 99.95 ? 3 : 2;
  const appSg = serverless ? 'aws_security_group.lambda.id' : k8s ? 'aws_eks_cluster.main.vpc_config[0].cluster_security_group_id' : 'aws_security_group.app.id';

  const files: Record<string, string> = {};

  files['versions.tf'] = `
terraform {
  required_version = ">= 1.6"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
${serverless ? `    archive = {
      source  = "hashicorp/archive"
      version = "~> 2.7"
    }` : ''}
  }
}
`;

  files['providers.tf'] = `
provider "aws" {
  region = var.region

  default_tags {
    tags = local.tags
  }
}
`;

  files['variables.tf'] = `
variable "project_name" {
  description = "Prefix for resource names."
  type        = string
  default     = ${str(ctx.name)}
}

variable "region" {
  description = "Primary AWS region."
  type        = string
  default     = ${str(ctx.region)}
}
${f.dr ? `
variable "dr_region" {
  description = "Region for the warm-standby database replica."
  type        = string
  default     = ${str(ctx.drRegion)}
}
` : ''}
variable "vpc_cidr" {
  description = "CIDR range for the VPC."
  type        = string
  default     = "10.40.0.0/16"
}
${alb ? `
variable "certificate_arn" {
  description = "ACM certificate ARN for the load balancer's HTTPS listener (same region)."
  type        = string
}
` : ''}${paas ? `
variable "container_image" {
  description = "Application container image."
  type        = string
  default     = "public.ecr.aws/nginx/nginx:stable-alpine"
}

variable "container_port" {
  description = "Port the container listens on."
  type        = number
  default     = 80
}

variable "task_min_count" {
  description = "Minimum Fargate tasks (1 vCPU / 2 GiB each)."
  type        = number
  default     = ${ctx.compute.min}
}

variable "task_max_count" {
  description = "Maximum Fargate tasks."
  type        = number
  default     = ${ctx.compute.max}
}
` : ''}${vm || k8s ? `
variable "instance_type" {
  description = "Instance type for ${k8s ? 'worker nodes' : 'application servers'} (2 vCPU / 8 GiB per the proposal)."
  type        = string
  default     = "m7i.large"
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
` : ''}${k8s ? `
variable "kubernetes_version" {
  description = "EKS Kubernetes version."
  type        = string
  default     = "1.34"
}

variable "api_allowed_cidrs" {
  description = "CIDRs allowed to reach the public Kubernetes API endpoint."
  type        = list(string)
  default     = ["0.0.0.0/0"]
}
` : ''}
variable "db_instance_class" {
  description = "RDS instance class (${ctx.option.sizing.db.label})."
  type        = string
  default     = ${str(DB_CLASS[ctx.db.tier]!)}
}

variable "db_allocated_storage" {
  description = "Initial database storage in GB."
  type        = number
  default     = ${ctx.db.storageGb}
}

variable "db_multi_az" {
  description = "Run a synchronous standby in a second availability zone."
  type        = bool
  default     = ${f.dbHa}
}
${f.cache ? `
variable "cache_node_type" {
  description = "ElastiCache node type."
  type        = string
  default     = ${str(CACHE_NODE[ctx.cacheSize - 1]!)}
}
` : ''}
variable "log_retention_days" {
  description = "CloudWatch log retention."
  type        = number
  default     = ${ctx.logRetentionDays}
}

variable "alert_email" {
  description = "Email address for operational alerts (leave empty to skip the subscription)."
  type        = string
  default     = ""
}
${cloudfront && alb ? `
variable "origin_domain_name" {
  description = "DNS name pointing at the load balancer that matches its certificate; CloudFront connects to the origin over HTTPS. Defaults to the ALB DNS name."
  type        = string
  default     = ""
}
` : ''}`;

  files['main.tf'] = `
locals {
  name  = var.project_name
  short = substr(var.project_name, 0, 20)
  azs   = slice(data.aws_availability_zones.available.names, 0, ${azCount})
  tags  = ${strMap(ctx.tags)}
}

data "aws_availability_zones" "available" {
  state = "available"
}

data "aws_caller_identity" "current" {}

data "aws_partition" "current" {}
`;

  // ---------------------------------------------------------------- network
  const natCount = f.ha ? 'length(local.azs)' : '1';
  files['network.tf'] = `
resource "aws_vpc" "main" {
  cidr_block           = var.vpc_cidr
  enable_dns_support   = true
  enable_dns_hostnames = true

  tags = {
    Name = "\${local.name}-vpc"
  }
}

resource "aws_internet_gateway" "main" {
  vpc_id = aws_vpc.main.id
}

resource "aws_subnet" "public" {
  count             = length(local.azs)
  vpc_id            = aws_vpc.main.id
  cidr_block        = cidrsubnet(var.vpc_cidr, 8, count.index)
  availability_zone = local.azs[count.index]

  tags = {
    Name                     = "\${local.name}-public-\${local.azs[count.index]}"
    "kubernetes.io/role/elb" = "1"
  }
}

resource "aws_subnet" "private" {
  count             = length(local.azs)
  vpc_id            = aws_vpc.main.id
  cidr_block        = cidrsubnet(var.vpc_cidr, 8, count.index + 10)
  availability_zone = local.azs[count.index]

  tags = {
    Name                              = "\${local.name}-private-\${local.azs[count.index]}"
    "kubernetes.io/role/internal-elb" = "1"
  }
}

resource "aws_subnet" "data" {
  count             = length(local.azs)
  vpc_id            = aws_vpc.main.id
  cidr_block        = cidrsubnet(var.vpc_cidr, 8, count.index + 20)
  availability_zone = local.azs[count.index]

  tags = {
    Name = "\${local.name}-data-\${local.azs[count.index]}"
  }
}

resource "aws_route_table" "public" {
  vpc_id = aws_vpc.main.id

  route {
    cidr_block = "0.0.0.0/0"
    gateway_id = aws_internet_gateway.main.id
  }
}

resource "aws_route_table_association" "public" {
  count          = length(local.azs)
  subnet_id      = aws_subnet.public[count.index].id
  route_table_id = aws_route_table.public.id
}
${f.nat ? `
resource "aws_eip" "nat" {
  count  = ${natCount}
  domain = "vpc"
}

resource "aws_nat_gateway" "main" {
  count         = ${natCount}
  allocation_id = aws_eip.nat[count.index].id
  subnet_id     = aws_subnet.public[count.index].id

  depends_on = [aws_internet_gateway.main]
}
` : ''}
resource "aws_route_table" "private" {
  count  = length(local.azs)
  vpc_id = aws_vpc.main.id
${f.nat ? `
  route {
    cidr_block     = "0.0.0.0/0"
    nat_gateway_id = aws_nat_gateway.main[min(count.index, length(aws_nat_gateway.main) - 1)].id
  }` : ''}
}

resource "aws_route_table_association" "private" {
  count          = length(local.azs)
  subnet_id      = aws_subnet.private[count.index].id
  route_table_id = aws_route_table.private[count.index].id
}

resource "aws_route_table_association" "data" {
  count          = length(local.azs)
  subnet_id      = aws_subnet.data[count.index].id
  route_table_id = aws_route_table.private[count.index].id
}

# Free gateway endpoint: S3 traffic stays on the AWS network.
resource "aws_vpc_endpoint" "s3" {
  vpc_id            = aws_vpc.main.id
  service_name      = "com.amazonaws.\${var.region}.s3"
  vpc_endpoint_type = "Gateway"
  route_table_ids   = aws_route_table.private[*].id
}
${f.queue && !f.nat ? `
# Without NAT, private workloads reach SQS through an interface endpoint.
resource "aws_security_group" "endpoints" {
  name_prefix = "\${local.short}-vpce-"
  description = "Interface VPC endpoints"
  vpc_id      = aws_vpc.main.id
}

resource "aws_vpc_security_group_ingress_rule" "endpoints_https" {
  security_group_id = aws_security_group.endpoints.id
  description       = "HTTPS from the VPC"
  cidr_ipv4         = var.vpc_cidr
  ip_protocol       = "tcp"
  from_port         = 443
  to_port           = 443
}

resource "aws_vpc_endpoint" "sqs" {
  vpc_id              = aws_vpc.main.id
  service_name        = "com.amazonaws.\${var.region}.sqs"
  vpc_endpoint_type   = "Interface"
  subnet_ids          = aws_subnet.private[*].id
  security_group_ids  = [aws_security_group.endpoints.id]
  private_dns_enabled = true
}
` : ''}${f.regulated ? `
# VPC flow logs for network forensics (required evidence for most regulated frameworks).
resource "aws_cloudwatch_log_group" "flow_logs" {
  name              = "/vpc/\${local.name}/flow-logs"
  retention_in_days = var.log_retention_days
  kms_key_id        = aws_kms_key.main.arn
}

resource "aws_iam_role" "flow_logs" {
  name_prefix = "\${local.short}-flowlogs-"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "vpc-flow-logs.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
}

resource "aws_iam_role_policy" "flow_logs" {
  role = aws_iam_role.flow_logs.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = ["logs:CreateLogStream", "logs:PutLogEvents", "logs:DescribeLogStreams"]
      Resource = "\${aws_cloudwatch_log_group.flow_logs.arn}:*"
    }]
  })
}

resource "aws_flow_log" "main" {
  vpc_id          = aws_vpc.main.id
  traffic_type    = "ALL"
  log_destination = aws_cloudwatch_log_group.flow_logs.arn
  iam_role_arn    = aws_iam_role.flow_logs.arn
}
` : ''}`;

  // ---------------------------------------------------------------- compute
  const albSection = alb
    ? `
resource "aws_security_group" "alb" {
  name_prefix = "\${local.short}-alb-"
  description = "Public HTTPS entry point"
  vpc_id      = aws_vpc.main.id
}
${cloudfront ? `
# Only CloudFront's origin-facing addresses may reach the load balancer.
data "aws_ec2_managed_prefix_list" "cloudfront" {
  name = "com.amazonaws.global.cloudfront.origin-facing"
}

resource "aws_vpc_security_group_ingress_rule" "alb_https" {
  security_group_id = aws_security_group.alb.id
  description       = "HTTPS from CloudFront"
  prefix_list_id    = data.aws_ec2_managed_prefix_list.cloudfront.id
  ip_protocol       = "tcp"
  from_port         = 443
  to_port           = 443
}
` : `
resource "aws_vpc_security_group_ingress_rule" "alb_https" {
  security_group_id = aws_security_group.alb.id
  description       = "HTTPS from the internet"
  cidr_ipv4         = "0.0.0.0/0"
  ip_protocol       = "tcp"
  from_port         = 443
  to_port           = 443
}

resource "aws_vpc_security_group_ingress_rule" "alb_http" {
  security_group_id = aws_security_group.alb.id
  description       = "HTTP (redirected to HTTPS)"
  cidr_ipv4         = "0.0.0.0/0"
  ip_protocol       = "tcp"
  from_port         = 80
  to_port           = 80
}
`}
resource "aws_vpc_security_group_egress_rule" "alb_to_app" {
  security_group_id            = aws_security_group.alb.id
  description                  = "To application targets"
  referenced_security_group_id = aws_security_group.app.id
  ip_protocol                  = "tcp"
  from_port                    = ${paas ? 'var.container_port' : '80'}
  to_port                      = ${paas ? 'var.container_port' : '80'}
}

resource "aws_lb" "main" {
  name                       = "\${local.short}-alb"
  load_balancer_type         = "application"
  internal                   = false
  security_groups            = [aws_security_group.alb.id]
  subnets                    = aws_subnet.public[*].id
  drop_invalid_header_fields = true
  enable_deletion_protection = true
}

resource "aws_lb_target_group" "app" {
  name                 = "\${local.short}-tg"
  port                 = ${paas ? 'var.container_port' : '80'}
  protocol             = "HTTP"
  vpc_id               = aws_vpc.main.id
  target_type          = ${paas ? '"ip"' : '"instance"'}
  deregistration_delay = 30

  health_check {
    path                = "/"
    matcher             = "200-399"
    healthy_threshold   = 2
    unhealthy_threshold = 3
  }
}

resource "aws_lb_listener" "https" {
  load_balancer_arn = aws_lb.main.arn
  port              = 443
  protocol          = "HTTPS"
  ssl_policy        = "ELBSecurityPolicy-TLS13-1-2-2021-06"
  certificate_arn   = var.certificate_arn

  default_action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.app.arn
  }
}
${cloudfront ? '' : `
resource "aws_lb_listener" "http_redirect" {
  load_balancer_arn = aws_lb.main.arn
  port              = 80
  protocol          = "HTTP"

  default_action {
    type = "redirect"

    redirect {
      port        = "443"
      protocol    = "HTTPS"
      status_code = "HTTP_301"
    }
  }
}
`}`
    : '';

  const appSgSection = alb
    ? `
resource "aws_security_group" "app" {
  name_prefix = "\${local.short}-app-"
  description = "Application tier"
  vpc_id      = aws_vpc.main.id
}

resource "aws_vpc_security_group_ingress_rule" "app_from_alb" {
  security_group_id            = aws_security_group.app.id
  description                  = "From the load balancer"
  referenced_security_group_id = aws_security_group.alb.id
  ip_protocol                  = "tcp"
  from_port                    = ${paas ? 'var.container_port' : '80'}
  to_port                      = ${paas ? 'var.container_port' : '80'}
}

resource "aws_vpc_security_group_egress_rule" "app_all" {
  security_group_id = aws_security_group.app.id
  description       = "Outbound to AWS APIs, data tier and updates"
  cidr_ipv4         = "0.0.0.0/0"
  ip_protocol       = "-1"
}
`
    : '';

  // Least-privilege access the application needs to its own data services.
  const appPolicyStatements = [
    `{
      Effect   = "Allow"
      Action   = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject", "s3:ListBucket"]
      Resource = [aws_s3_bucket.assets.arn, "\${aws_s3_bucket.assets.arn}/*"]
    }`,
    `{
      Effect   = "Allow"
      Action   = ["secretsmanager:GetSecretValue"]
      Resource = [aws_db_instance.main.master_user_secret[0].secret_arn, aws_secretsmanager_secret.app.arn]
    }`,
    f.queue
      ? `{
      Effect   = "Allow"
      Action   = ["sqs:SendMessage", "sqs:ReceiveMessage", "sqs:DeleteMessage", "sqs:GetQueueAttributes"]
      Resource = [aws_sqs_queue.jobs.arn]
    }`
      : '',
    kms
      ? `{
      Effect   = "Allow"
      Action   = ["kms:Decrypt", "kms:GenerateDataKey"]
      Resource = [aws_kms_key.main.arn]
    }`
      : '',
  ].filter(Boolean);
  const appPolicy = (role: string) => `
resource "aws_iam_role_policy" "app" {
  name = "app-data-access"
  role = ${role}
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      ${appPolicyStatements.join(',\n      ')}
    ]
  })
}
`;
  // Non-secret connection settings passed to the application as environment variables.
  const appEnvLocals = `
locals {
  app_env = {
    DB_HOST = aws_db_instance.main.address
    DB_NAME = aws_db_instance.main.db_name
    ASSETS_BUCKET = aws_s3_bucket.assets.bucket${f.cache ? '\n    CACHE_HOST = aws_elasticache_replication_group.main.primary_endpoint_address' : ''}${f.queue ? '\n    QUEUE_URL = aws_sqs_queue.jobs.url' : ''}
  }
}
`;

  let compute = '';
  if (paas) {
    compute = `${albSection}${appSgSection}
resource "aws_ecs_cluster" "main" {
  name = local.name

  setting {
    name  = "containerInsights"
    value = "enhanced"
  }
}

resource "aws_cloudwatch_log_group" "app" {
  name              = "/ecs/\${local.name}"
  retention_in_days = var.log_retention_days
  kms_key_id        = ${kmsArn}
}

resource "aws_iam_role" "task_execution" {
  name_prefix = "\${local.short}-exec-"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "ecs-tasks.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
}

resource "aws_iam_role_policy_attachment" "task_execution" {
  role       = aws_iam_role.task_execution.name
  policy_arn = "arn:\${data.aws_partition.current.partition}:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy"
}

# Lets ECS inject the database credentials from Secrets Manager into the container.
resource "aws_iam_role_policy" "task_execution_secrets" {
  name = "read-db-secret"
  role = aws_iam_role.task_execution.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = ["secretsmanager:GetSecretValue"]
      Resource = [aws_db_instance.main.master_user_secret[0].secret_arn]
    }]
  })
}

resource "aws_iam_role" "task" {
  name_prefix = "\${local.short}-task-"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "ecs-tasks.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
}
${appPolicy('aws_iam_role.task.id')}
resource "aws_ecs_task_definition" "app" {
  family                   = local.name
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = 1024
  memory                   = 2048
  execution_role_arn       = aws_iam_role.task_execution.arn
  task_role_arn            = aws_iam_role.task.arn

  runtime_platform {
    operating_system_family = "LINUX"
    cpu_architecture        = "X86_64"
  }

  container_definitions = jsonencode([{
    name      = "app"
    image     = var.container_image
    essential = true
    portMappings = [{
      containerPort = var.container_port
      protocol      = "tcp"
    }]
    environment = [for k, v in local.app_env : { name = k, value = tostring(v) }]
    secrets = [{
      name      = "DB_CREDENTIALS"
      valueFrom = aws_db_instance.main.master_user_secret[0].secret_arn
    }]
    logConfiguration = {
      logDriver = "awslogs"
      options = {
        awslogs-group         = aws_cloudwatch_log_group.app.name
        awslogs-region        = var.region
        awslogs-stream-prefix = "app"
      }
    }
  }])
}

resource "aws_ecs_service" "app" {
  name            = "app"
  cluster         = aws_ecs_cluster.main.id
  task_definition = aws_ecs_task_definition.app.arn
  desired_count   = var.task_min_count
  launch_type     = "FARGATE"

  network_configuration {
    subnets          = ${paasPublic ? 'aws_subnet.public[*].id' : 'aws_subnet.private[*].id'}
    security_groups  = [aws_security_group.app.id]
    assign_public_ip = ${paasPublic}
  }

  load_balancer {
    target_group_arn = aws_lb_target_group.app.arn
    container_name   = "app"
    container_port   = var.container_port
  }

  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }

  lifecycle {
    ignore_changes = [desired_count]
  }

  depends_on = [aws_lb_listener.https]
}

resource "aws_appautoscaling_target" "app" {
  service_namespace  = "ecs"
  resource_id        = "service/\${aws_ecs_cluster.main.name}/\${aws_ecs_service.app.name}"
  scalable_dimension = "ecs:service:DesiredCount"
  min_capacity       = var.task_min_count
  max_capacity       = var.task_max_count
}

resource "aws_appautoscaling_policy" "cpu" {
  name               = "cpu-target"
  policy_type        = "TargetTrackingScaling"
  service_namespace  = aws_appautoscaling_target.app.service_namespace
  resource_id        = aws_appautoscaling_target.app.resource_id
  scalable_dimension = aws_appautoscaling_target.app.scalable_dimension

  target_tracking_scaling_policy_configuration {
    target_value = 60

    predefined_metric_specification {
      predefined_metric_type = "ECSServiceAverageCPUUtilization"
    }
  }
}
`;
  } else if (vm) {
    compute = `${albSection}${appSgSection}
data "aws_ssm_parameter" "al2023" {
  name = "/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-x86_64"
}

resource "aws_iam_role" "instance" {
  name_prefix = "\${local.short}-ec2-"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "ec2.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
}

# Session Manager replaces SSH; Patch Manager and the CloudWatch agent use the same role.
resource "aws_iam_role_policy_attachment" "instance" {
  for_each   = toset(["AmazonSSMManagedInstanceCore", "CloudWatchAgentServerPolicy"])
  role       = aws_iam_role.instance.name
  policy_arn = "arn:\${data.aws_partition.current.partition}:iam::aws:policy/\${each.value}"
}
${appPolicy('aws_iam_role.instance.id')}
resource "aws_iam_instance_profile" "app" {
  name_prefix = "\${local.short}-"
  role        = aws_iam_role.instance.name
}

resource "aws_launch_template" "app" {
  name_prefix            = "\${local.short}-"
  image_id               = data.aws_ssm_parameter.al2023.value
  instance_type          = var.instance_type
  vpc_security_group_ids = [aws_security_group.app.id]
  user_data              = filebase64("\${path.module}/scripts/bootstrap.sh")

  iam_instance_profile {
    arn = aws_iam_instance_profile.app.arn
  }

  metadata_options {
    http_tokens                 = "required"
    http_put_response_hop_limit = 1
  }

  monitoring {
    enabled = true
  }

  block_device_mappings {
    device_name = "/dev/xvda"

    ebs {
      volume_size = 30
      volume_type = "gp3"
      encrypted   = true
      kms_key_id  = ${kmsArn}
    }
  }

  tag_specifications {
    resource_type = "instance"
    tags          = merge(local.tags, { Name = "\${local.name}-app" })
  }
}

resource "aws_autoscaling_group" "app" {
  name_prefix               = "\${local.short}-"
  min_size                  = var.min_size
  desired_capacity          = var.desired_size
  max_size                  = var.max_size
  vpc_zone_identifier       = aws_subnet.private[*].id
  target_group_arns         = [aws_lb_target_group.app.arn]
  health_check_type         = "ELB"
  health_check_grace_period = 120

  launch_template {
    id      = aws_launch_template.app.id
    version = "$Latest"
  }

  instance_refresh {
    strategy = "Rolling"

    preferences {
      min_healthy_percentage = 90
    }
  }

  lifecycle {
    ignore_changes = [desired_capacity]
  }
}

resource "aws_autoscaling_policy" "cpu" {
  name                   = "cpu-target"
  autoscaling_group_name = aws_autoscaling_group.app.name
  policy_type            = "TargetTrackingScaling"

  target_tracking_configuration {
    target_value = 60

    predefined_metric_specification {
      predefined_metric_type = "ASGAverageCPUUtilization"
    }
  }
}
`;
    files['scripts/bootstrap.sh'] = `#!/bin/bash
# Placeholder bootstrap: replace with your application install (or bake a golden AMI with Packer).
set -euo pipefail
dnf install -y nginx amazon-cloudwatch-agent
systemctl enable --now nginx
`;
  } else if (k8s) {
    compute = `
resource "aws_iam_role" "cluster" {
  name_prefix = "\${local.short}-eks-"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "eks.amazonaws.com" }
      Action    = ["sts:AssumeRole", "sts:TagSession"]
    }]
  })
}

resource "aws_iam_role_policy_attachment" "cluster" {
  role       = aws_iam_role.cluster.name
  policy_arn = "arn:\${data.aws_partition.current.partition}:iam::aws:policy/AmazonEKSClusterPolicy"
}

resource "aws_cloudwatch_log_group" "eks" {
  name              = "/aws/eks/\${local.name}/cluster"
  retention_in_days = var.log_retention_days
  kms_key_id        = ${kmsArn}
}

resource "aws_eks_cluster" "main" {
  name                      = local.name
  version                   = var.kubernetes_version
  role_arn                  = aws_iam_role.cluster.arn
  enabled_cluster_log_types = ["api", "audit", "authenticator"]

  vpc_config {
    subnet_ids              = aws_subnet.private[*].id
    endpoint_private_access = true
    endpoint_public_access  = true
    public_access_cidrs     = var.api_allowed_cidrs
  }

  access_config {
    authentication_mode                         = "API"
    bootstrap_cluster_creator_admin_permissions = true
  }
${kms ? `
  encryption_config {
    resources = ["secrets"]

    provider {
      key_arn = aws_kms_key.main.arn
    }
  }
` : ''}
  depends_on = [aws_iam_role_policy_attachment.cluster, aws_cloudwatch_log_group.eks]
}

resource "aws_iam_role" "node" {
  name_prefix = "\${local.short}-node-"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "ec2.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
}

resource "aws_iam_role_policy_attachment" "node" {
  for_each   = toset(["AmazonEKSWorkerNodePolicy", "AmazonEKS_CNI_Policy", "AmazonEC2ContainerRegistryReadOnly", "AmazonSSMManagedInstanceCore"])
  role       = aws_iam_role.node.name
  policy_arn = "arn:\${data.aws_partition.current.partition}:iam::aws:policy/\${each.value}"
}

resource "aws_eks_node_group" "main" {
  cluster_name    = aws_eks_cluster.main.name
  node_group_name = "general"
  node_role_arn   = aws_iam_role.node.arn
  subnet_ids      = aws_subnet.private[*].id
  instance_types  = [var.instance_type]

  scaling_config {
    min_size     = var.min_size
    desired_size = var.desired_size
    max_size     = var.max_size
  }

  update_config {
    max_unavailable = 1
  }

  lifecycle {
    ignore_changes = [scaling_config[0].desired_size]
  }

  depends_on = [aws_iam_role_policy_attachment.node]
}

resource "aws_eks_addon" "core" {
  for_each     = toset(["vpc-cni", "coredns", "kube-proxy", "eks-pod-identity-agent"])
  cluster_name = aws_eks_cluster.main.name
  addon_name   = each.value

  depends_on = [aws_eks_node_group.main]
}

# Workload role for the application, bound to a Kubernetes service account through EKS Pod Identity.
resource "aws_iam_role" "app" {
  name_prefix = "\${local.short}-app-"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "pods.eks.amazonaws.com" }
      Action    = ["sts:AssumeRole", "sts:TagSession"]
    }]
  })
}
${appPolicy('aws_iam_role.app.id')}
resource "aws_eks_pod_identity_association" "app" {
  cluster_name    = aws_eks_cluster.main.name
  namespace       = "app"
  service_account = "app"
  role_arn        = aws_iam_role.app.arn
}
`;
  } else {
    compute = `
resource "aws_security_group" "lambda" {
  name_prefix = "\${local.short}-fn-"
  description = "Lambda functions"
  vpc_id      = aws_vpc.main.id
}

resource "aws_vpc_security_group_egress_rule" "lambda_all" {
  security_group_id = aws_security_group.lambda.id
  description       = "Outbound to the data tier and AWS APIs"
  cidr_ipv4         = "0.0.0.0/0"
  ip_protocol       = "-1"
}

data "archive_file" "function" {
  type        = "zip"
  source_dir  = "\${path.module}/src"
  output_path = "\${path.module}/build/function.zip"
}

resource "aws_iam_role" "function" {
  name_prefix = "\${local.short}-fn-"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "lambda.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
}

resource "aws_iam_role_policy_attachment" "function" {
  for_each   = toset(["service-role/AWSLambdaBasicExecutionRole", "service-role/AWSLambdaVPCAccessExecutionRole", "AWSXRayDaemonWriteAccess"])
  role       = aws_iam_role.function.name
  policy_arn = "arn:\${data.aws_partition.current.partition}:iam::aws:policy/\${each.value}"
}
${appPolicy('aws_iam_role.function.id')}
resource "aws_cloudwatch_log_group" "function" {
  name              = "/aws/lambda/\${local.name}-api"
  retention_in_days = var.log_retention_days
  kms_key_id        = ${kmsArn}
}

resource "aws_lambda_function" "api" {
  function_name    = "\${local.name}-api"
  role             = aws_iam_role.function.arn
  runtime          = "nodejs22.x"
  handler          = "index.handler"
  architectures    = ["arm64"]
  filename         = data.archive_file.function.output_path
  source_code_hash = data.archive_file.function.output_base64sha256
  memory_size      = 512
  timeout          = 15
  kms_key_arn      = ${kmsArn}

  vpc_config {
    subnet_ids         = aws_subnet.private[*].id
    security_group_ids = [aws_security_group.lambda.id]
  }

  environment {
    variables = merge(local.app_env, {
      DB_SECRET_ARN = aws_db_instance.main.master_user_secret[0].secret_arn
    })
  }

  tracing_config {
    mode = "Active"
  }

  logging_config {
    log_format = "JSON"
    log_group  = aws_cloudwatch_log_group.function.name
  }
}

resource "aws_cloudwatch_log_group" "api_access" {
  name              = "/aws/apigateway/\${local.name}"
  retention_in_days = var.log_retention_days
  kms_key_id        = ${kmsArn}
}

resource "aws_apigatewayv2_api" "main" {
  name          = "\${local.name}-api"
  protocol_type = "HTTP"
}

resource "aws_apigatewayv2_integration" "function" {
  api_id                 = aws_apigatewayv2_api.main.id
  integration_type       = "AWS_PROXY"
  integration_uri        = aws_lambda_function.api.invoke_arn
  payload_format_version = "2.0"
}

resource "aws_apigatewayv2_route" "default" {
  api_id    = aws_apigatewayv2_api.main.id
  route_key = "$default"
  target    = "integrations/\${aws_apigatewayv2_integration.function.id}"
}

resource "aws_apigatewayv2_stage" "default" {
  api_id      = aws_apigatewayv2_api.main.id
  name        = "$default"
  auto_deploy = true

  default_route_settings {
    throttling_burst_limit = ${Math.max(100, Math.ceil(ctx.req.scale.peakRps * 2))}
    throttling_rate_limit  = ${Math.max(50, Math.ceil(ctx.req.scale.peakRps * 1.5))}
  }

  access_log_settings {
    destination_arn = aws_cloudwatch_log_group.api_access.arn
    format = jsonencode({
      requestId = "$context.requestId"
      ip        = "$context.identity.sourceIp"
      method    = "$context.httpMethod"
      path      = "$context.path"
      status    = "$context.status"
      latency   = "$context.responseLatency"
    })
  }
}

resource "aws_lambda_permission" "api_gateway" {
  statement_id  = "AllowAPIGatewayInvoke"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.api.function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "\${aws_apigatewayv2_api.main.execution_arn}/*/*"
}
`;
    files['src/index.mjs'] = `// Placeholder handler — replace with your application code.
export const handler = async (event) => ({
  statusCode: 200,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ ok: true, path: event.rawPath }),
});
`;
  }
  files['compute.tf'] = k8s ? compute : appEnvLocals + compute;

  // ---------------------------------------------------------------- data
  files['data.tf'] = `
resource "aws_security_group" "db" {
  name_prefix = "\${local.short}-db-"
  description = "PostgreSQL"
  vpc_id      = aws_vpc.main.id
}

resource "aws_vpc_security_group_ingress_rule" "db_from_app" {
  security_group_id            = aws_security_group.db.id
  description                  = "PostgreSQL from the application tier"
  referenced_security_group_id = ${appSg}
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
}

resource "aws_db_subnet_group" "main" {
  name       = "\${local.name}-db"
  subnet_ids = aws_subnet.data[*].id
}

resource "aws_db_instance" "main" {
  identifier                          = "\${local.name}-db"
  engine                              = "postgres"
  engine_version                      = "17"
  instance_class                      = var.db_instance_class
  allocated_storage                   = var.db_allocated_storage
  max_allocated_storage               = ${ctx.db.maxStorageGb}
  storage_type                        = "gp3"
  storage_encrypted                   = true
  kms_key_id                          = ${kmsArn}
  db_name                             = "app"
  username                            = "app_admin"
  manage_master_user_password         = true
  master_user_secret_kms_key_id       = ${kms ? 'aws_kms_key.main.key_id' : 'null'}
  iam_database_authentication_enabled = true
  multi_az                            = var.db_multi_az
  db_subnet_group_name                = aws_db_subnet_group.main.name
  vpc_security_group_ids              = [aws_security_group.db.id]
  backup_retention_period             = ${ctx.db.backupDays}
  copy_tags_to_snapshot               = true
  deletion_protection                 = true
  skip_final_snapshot                 = false
  final_snapshot_identifier           = "\${local.name}-db-final"
  auto_minor_version_upgrade          = true
  performance_insights_enabled        = true
  performance_insights_kms_key_id     = ${kmsArn}
  enabled_cloudwatch_logs_exports     = ["postgresql", "upgrade"]
}
${f.cache ? `
resource "aws_security_group" "cache" {
  name_prefix = "\${local.short}-cache-"
  description = "Valkey"
  vpc_id      = aws_vpc.main.id
}

resource "aws_vpc_security_group_ingress_rule" "cache_from_app" {
  security_group_id            = aws_security_group.cache.id
  description                  = "Valkey from the application tier"
  referenced_security_group_id = ${appSg}
  ip_protocol                  = "tcp"
  from_port                    = 6379
  to_port                      = 6379
}

resource "aws_elasticache_subnet_group" "main" {
  name       = "\${local.name}-cache"
  subnet_ids = aws_subnet.data[*].id
}

resource "aws_elasticache_replication_group" "main" {
  replication_group_id       = "\${local.short}-cache"
  description                = "Session store and hot-path cache"
  engine                     = "valkey"
  engine_version             = "8.0"
  node_type                  = var.cache_node_type
  num_cache_clusters         = ${f.cacheHa ? 2 : 1}
  automatic_failover_enabled = ${f.cacheHa}
  multi_az_enabled           = ${f.cacheHa}
  subnet_group_name          = aws_elasticache_subnet_group.main.name
  security_group_ids         = [aws_security_group.cache.id]
  at_rest_encryption_enabled = true
  transit_encryption_enabled = true
  kms_key_id                 = ${kmsArn}
  snapshot_retention_limit   = 3
}
` : ''}
resource "aws_s3_bucket" "assets" {
  bucket = "\${local.name}-assets-\${data.aws_caller_identity.current.account_id}"
}

resource "aws_s3_bucket_public_access_block" "assets" {
  bucket                  = aws_s3_bucket.assets.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_ownership_controls" "assets" {
  bucket = aws_s3_bucket.assets.id

  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

resource "aws_s3_bucket_versioning" "assets" {
  bucket = aws_s3_bucket.assets.id

  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "assets" {
  bucket = aws_s3_bucket.assets.id

  rule {
    bucket_key_enabled = ${kms}

    apply_server_side_encryption_by_default {
      sse_algorithm     = ${kms ? '"aws:kms"' : '"AES256"'}
      kms_master_key_id = ${kmsArn}
    }
  }
}
${f.queue ? `
resource "aws_sqs_queue" "jobs_dlq" {
  name                      = "\${local.name}-jobs-dlq"
  message_retention_seconds = 1209600
  sqs_managed_sse_enabled   = ${kms ? 'null' : 'true'}
  kms_master_key_id         = ${kms ? 'aws_kms_key.main.id' : 'null'}
}

resource "aws_sqs_queue" "jobs" {
  name                       = "\${local.name}-jobs"
  visibility_timeout_seconds = 120
  sqs_managed_sse_enabled    = ${kms ? 'null' : 'true'}
  kms_master_key_id          = ${kms ? 'aws_kms_key.main.id' : 'null'}
  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.jobs_dlq.arn
    maxReceiveCount     = 5
  })
}
` : ''}`;

  // ---------------------------------------------------------------- edge
  let edge = '';
  if (cloudfront) {
    const appOrigin = alb
      ? 'coalesce(var.origin_domain_name, aws_lb.main.dns_name)'
      : serverless
        ? 'replace(aws_apigatewayv2_api.main.api_endpoint, "https://", "")'
        : null;
    edge += `
data "aws_cloudfront_cache_policy" "optimized" {
  name = "Managed-CachingOptimized"
}

data "aws_cloudfront_cache_policy" "disabled" {
  name = "Managed-CachingDisabled"
}

data "aws_cloudfront_origin_request_policy" "all_viewer" {
  name = "Managed-AllViewerExceptHostHeader"
}

resource "aws_cloudfront_origin_access_control" "assets" {
  name                              = "\${local.name}-assets"
  origin_access_control_origin_type = "s3"
  signing_behavior                  = "always"
  signing_protocol                  = "sigv4"
}

resource "aws_cloudfront_distribution" "main" {
  enabled         = true
  is_ipv6_enabled = true
  comment         = "\${local.name} edge"
  price_class     = "PriceClass_100"
  web_acl_id      = ${f.waf ? 'aws_wafv2_web_acl.main.arn' : 'null'}

  origin {
    origin_id                = "assets"
    domain_name              = aws_s3_bucket.assets.bucket_regional_domain_name
    origin_access_control_id = aws_cloudfront_origin_access_control.assets.id
  }
${appOrigin ? `
  origin {
    origin_id   = "app"
    domain_name = ${appOrigin}

    custom_origin_config {
      http_port              = 80
      https_port             = 443
      origin_protocol_policy = "https-only"
      origin_ssl_protocols   = ["TLSv1.2"]
    }
  }
` : ''}
  default_cache_behavior {
    target_origin_id         = ${appOrigin ? '"app"' : '"assets"'}
    viewer_protocol_policy   = "redirect-to-https"
    allowed_methods          = ${appOrigin ? '["GET", "HEAD", "OPTIONS", "PUT", "POST", "PATCH", "DELETE"]' : '["GET", "HEAD"]'}
    cached_methods           = ["GET", "HEAD"]
    compress                 = true
    cache_policy_id          = ${appOrigin ? 'data.aws_cloudfront_cache_policy.disabled.id' : 'data.aws_cloudfront_cache_policy.optimized.id'}
    origin_request_policy_id = ${appOrigin ? 'data.aws_cloudfront_origin_request_policy.all_viewer.id' : 'null'}
  }
${appOrigin ? `
  ordered_cache_behavior {
    path_pattern           = "/static/*"
    target_origin_id       = "assets"
    viewer_protocol_policy = "redirect-to-https"
    allowed_methods        = ["GET", "HEAD"]
    cached_methods         = ["GET", "HEAD"]
    compress               = true
    cache_policy_id        = data.aws_cloudfront_cache_policy.optimized.id
  }
` : ''}
  restrictions {
    geo_restriction {
      restriction_type = "none"
    }
  }

  viewer_certificate {
    cloudfront_default_certificate = true
  }
}

data "aws_iam_policy_document" "assets_cloudfront" {
  statement {
    actions   = ["s3:GetObject"]
    resources = ["\${aws_s3_bucket.assets.arn}/static/*"]

    principals {
      type        = "Service"
      identifiers = ["cloudfront.amazonaws.com"]
    }

    condition {
      test     = "StringEquals"
      variable = "AWS:SourceArn"
      values   = [aws_cloudfront_distribution.main.arn]
    }
  }
}

resource "aws_s3_bucket_policy" "assets" {
  bucket = aws_s3_bucket.assets.id
  policy = data.aws_iam_policy_document.assets_cloudfront.json

  depends_on = [aws_s3_bucket_public_access_block.assets]
}
`;
  }
  if (f.waf) {
    const managed = ['AWSManagedRulesCommonRuleSet', 'AWSManagedRulesKnownBadInputsRuleSet', 'AWSManagedRulesAmazonIpReputationList', ...(f.regulated ? ['AWSManagedRulesSQLiRuleSet'] : [])];
    edge += `
resource "aws_wafv2_web_acl" "main" {
  name   = "\${local.name}-waf"
  scope  = ${str(wafScope)}
${wafScope === 'CLOUDFRONT' ? '  # CloudFront web ACLs must live in us-east-1.\n  region = "us-east-1"\n' : ''}
  default_action {
    allow {}
  }
${managed
  .map(
    (name, i) => `
  rule {
    name     = ${str(name)}
    priority = ${(i + 1) * 10}

    override_action {
      none {}
    }

    statement {
      managed_rule_group_statement {
        name        = ${str(name)}
        vendor_name = "AWS"
      }
    }

    visibility_config {
      cloudwatch_metrics_enabled = true
      metric_name                = ${str(name)}
      sampled_requests_enabled   = true
    }
  }
`,
  )
  .join('')}
  rule {
    name     = "rate-limit-per-ip"
    priority = 100

    action {
      block {}
    }

    statement {
      rate_based_statement {
        limit              = 2000
        aggregate_key_type = "IP"
      }
    }

    visibility_config {
      cloudwatch_metrics_enabled = true
      metric_name                = "rate-limit-per-ip"
      sampled_requests_enabled   = true
    }
  }

  visibility_config {
    cloudwatch_metrics_enabled = true
    metric_name                = "\${local.name}-waf"
    sampled_requests_enabled   = true
  }
}
${wafScope === 'REGIONAL' && alb ? `
resource "aws_wafv2_web_acl_association" "alb" {
  resource_arn = aws_lb.main.arn
  web_acl_arn  = aws_wafv2_web_acl.main.arn
}
` : ''}`;
  }
  files['edge.tf'] = edge;

  // ---------------------------------------------------------------- security
  files['security.tf'] = `${kms ? `
# Customer-managed key for data at rest (databases, logs, buckets, secrets, queues).
resource "aws_kms_key" "main" {
  description             = "\${local.name} data encryption"
  enable_key_rotation     = true
  deletion_window_in_days = 30
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid       = "AccountAdmin"
        Effect    = "Allow"
        Principal = { AWS = "arn:\${data.aws_partition.current.partition}:iam::\${data.aws_caller_identity.current.account_id}:root" }
        Action    = "kms:*"
        Resource  = "*"
      },
      {
        Sid       = "CloudWatchLogs"
        Effect    = "Allow"
        Principal = { Service = "logs.\${var.region}.amazonaws.com" }
        Action    = ["kms:Encrypt", "kms:Decrypt", "kms:ReEncrypt*", "kms:GenerateDataKey*", "kms:Describe*"]
        Resource  = "*"
      }
    ]
  })
}

resource "aws_kms_alias" "main" {
  name          = "alias/\${local.name}"
  target_key_id = aws_kms_key.main.key_id
}
` : ''}
# Application secrets (API keys, third-party credentials). Set values outside Terraform.
resource "aws_secretsmanager_secret" "app" {
  name                    = "\${local.name}/app"
  kms_key_id              = ${kms ? 'aws_kms_key.main.arn' : 'null'}
  recovery_window_in_days = 7
}

# Threat detection and posture management. If these are already enabled organisation-wide,
# remove them here (an account can only have one detector / Security Hub subscription).
resource "aws_guardduty_detector" "main" {
  enable = true
}

resource "aws_securityhub_account" "main" {
  enable_default_standards = true
}
`;

  // ---------------------------------------------------------------- observability
  const alarms: string[] = [];
  if (alb)
    alarms.push(`
resource "aws_cloudwatch_metric_alarm" "alb_5xx" {
  alarm_name          = "\${local.name}-alb-5xx"
  alarm_description   = "Load balancer is returning server errors"
  namespace           = "AWS/ApplicationELB"
  metric_name         = "HTTPCode_ELB_5XX_Count"
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 2
  threshold           = 25
  comparison_operator = "GreaterThanThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.alerts.arn]

  dimensions = {
    LoadBalancer = aws_lb.main.arn_suffix
  }
}
`);
  if (serverless)
    alarms.push(`
resource "aws_cloudwatch_metric_alarm" "function_errors" {
  alarm_name          = "\${local.name}-function-errors"
  alarm_description   = "API function is throwing errors"
  namespace           = "AWS/Lambda"
  metric_name         = "Errors"
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 10
  comparison_operator = "GreaterThanThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.alerts.arn]

  dimensions = {
    FunctionName = aws_lambda_function.api.function_name
  }
}
`);
  alarms.push(`
resource "aws_cloudwatch_metric_alarm" "db_cpu" {
  alarm_name          = "\${local.name}-db-cpu"
  alarm_description   = "Database CPU is high"
  namespace           = "AWS/RDS"
  metric_name         = "CPUUtilization"
  statistic           = "Average"
  period              = 300
  evaluation_periods  = 3
  threshold           = 80
  comparison_operator = "GreaterThanThreshold"
  alarm_actions       = [aws_sns_topic.alerts.arn]

  dimensions = {
    DBInstanceIdentifier = aws_db_instance.main.identifier
  }
}

resource "aws_cloudwatch_metric_alarm" "db_storage" {
  alarm_name          = "\${local.name}-db-free-storage"
  alarm_description   = "Database free storage below 10 GB"
  namespace           = "AWS/RDS"
  metric_name         = "FreeStorageSpace"
  statistic           = "Minimum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 10737418240
  comparison_operator = "LessThanThreshold"
  alarm_actions       = [aws_sns_topic.alerts.arn]

  dimensions = {
    DBInstanceIdentifier = aws_db_instance.main.identifier
  }
}
`);
  files['observability.tf'] = `
resource "aws_sns_topic" "alerts" {
  name              = "\${local.name}-alerts"
  kms_master_key_id = ${kms ? 'aws_kms_key.main.id' : 'null'}
}

resource "aws_sns_topic_subscription" "email" {
  count     = var.alert_email == "" ? 0 : 1
  topic_arn = aws_sns_topic.alerts.arn
  protocol  = "email"
  endpoint  = var.alert_email
}
${alarms.join('')}`;

  // ---------------------------------------------------------------- DR
  if (f.dr) {
    files['dr.tf'] = `
# Warm standby: a cross-region read replica, promoted during a regional failover.
# AWS provider v6 resources accept a per-resource "region" argument, so no provider alias is needed.

resource "aws_kms_key" "dr" {
  region                  = var.dr_region
  description             = "\${local.name} DR replica encryption"
  enable_key_rotation     = true
  deletion_window_in_days = 30
}

resource "aws_vpc" "dr" {
  region               = var.dr_region
  cidr_block           = "10.41.0.0/16"
  enable_dns_support   = true
  enable_dns_hostnames = true

  tags = {
    Name = "\${local.name}-dr-vpc"
  }
}

data "aws_availability_zones" "dr" {
  region = var.dr_region
  state  = "available"
}

resource "aws_subnet" "dr_data" {
  count             = 2
  region            = var.dr_region
  vpc_id            = aws_vpc.dr.id
  cidr_block        = cidrsubnet("10.41.0.0/16", 8, count.index + 20)
  availability_zone = data.aws_availability_zones.dr.names[count.index]
}

resource "aws_db_subnet_group" "dr" {
  region     = var.dr_region
  name       = "\${local.name}-db-dr"
  subnet_ids = aws_subnet.dr_data[*].id
}

resource "aws_db_instance" "replica" {
  region                       = var.dr_region
  identifier                   = "\${local.name}-db-replica"
  replicate_source_db          = aws_db_instance.main.arn
  instance_class               = var.db_instance_class
  storage_encrypted            = true
  kms_key_id                   = aws_kms_key.dr.arn
  db_subnet_group_name         = aws_db_subnet_group.dr.name
  backup_retention_period      = 7
  deletion_protection          = true
  skip_final_snapshot          = true
  performance_insights_enabled = true
}
`;
  }

  // ---------------------------------------------------------------- outputs
  const outputs: [string, string, string][] = [];
  if (alb) outputs.push(['load_balancer_dns_name', 'aws_lb.main.dns_name', 'Point your application DNS record here (or at CloudFront when enabled).']);
  if (cloudfront) outputs.push(['cloudfront_domain_name', 'aws_cloudfront_distribution.main.domain_name', 'Public edge endpoint.']);
  if (serverless) outputs.push(['api_endpoint', 'aws_apigatewayv2_api.main.api_endpoint', 'HTTP API endpoint.']);
  if (k8s) {
    outputs.push(['cluster_name', 'aws_eks_cluster.main.name', 'EKS cluster name (aws eks update-kubeconfig --name ...).']);
    outputs.push(['cluster_endpoint', 'aws_eks_cluster.main.endpoint', 'Kubernetes API endpoint.']);
    if (f.waf) outputs.push(['waf_web_acl_arn', 'aws_wafv2_web_acl.main.arn', 'Set as alb.ingress.kubernetes.io/wafv2-acl-arn on your Ingress.']);
  }
  if (paas) outputs.push(['ecs_cluster_name', 'aws_ecs_cluster.main.name', 'ECS cluster running the service.']);
  outputs.push(['database_endpoint', 'aws_db_instance.main.address', 'PostgreSQL hostname.']);
  outputs.push(['database_secret_arn', 'aws_db_instance.main.master_user_secret[0].secret_arn', 'Secrets Manager secret holding the database credentials.']);
  if (f.cache) outputs.push(['cache_endpoint', 'aws_elasticache_replication_group.main.primary_endpoint_address', 'Valkey primary endpoint (TLS).']);
  outputs.push(['assets_bucket', 'aws_s3_bucket.assets.bucket', 'Bucket for documents, media and static assets.']);
  if (f.queue) outputs.push(['jobs_queue_url', 'aws_sqs_queue.jobs.url', 'Background job queue.']);
  if (f.dr) outputs.push(['dr_replica_endpoint', 'aws_db_instance.replica.address', 'Cross-region replica (promote during failover).']);
  files['outputs.tf'] = outputs
    .map(([n, v, d]) => `output "${n}" {\n  description = ${str(d)}\n  value       = ${v}\n}\n`)
    .join('\n');

  files['terraform.tfvars.example'] = [
    `region = ${str(ctx.region)}`,
    alb ? 'certificate_arn = "arn:aws:acm:REGION:ACCOUNT:certificate/ID"' : '',
    paas ? 'container_image = "ACCOUNT.dkr.ecr.REGION.amazonaws.com/app:1.0.0"' : '',
    'alert_email = "ops@example.com"',
  ]
    .filter(Boolean)
    .join('\n')
    .concat('\n');

  const mapping = [
    { component: 'Networking', resources: `VPC across ${azCount} AZs, public/private/data subnets${f.nat ? `, ${f.ha ? 'per-AZ ' : ''}NAT gateway${f.ha ? 's' : ''}` : ''}, S3 gateway endpoint${f.regulated ? ', VPC flow logs' : ''}` },
    {
      component: 'Compute',
      resources: paas
        ? `ECS cluster, Fargate service (${ctx.compute.min}–${ctx.compute.max} tasks, CPU target tracking)`
        : vm
          ? `Launch template (Amazon Linux 2023, IMDSv2), Auto Scaling group (${ctx.compute.min}–${ctx.compute.max})`
          : k8s
            ? `EKS cluster, managed node group (${ctx.compute.min}–${ctx.compute.max} × ${'m7i.large'}), core add-ons, Pod Identity role`
            : 'Lambda (Node.js 22, arm64) in private subnets',
    },
    ...(alb ? [{ component: 'Ingress', resources: 'Application Load Balancer, TLS 1.3 listener, target group' }] : []),
    ...(serverless ? [{ component: 'Ingress', resources: 'API Gateway HTTP API with throttling and access logs' }] : []),
    { component: 'Database', resources: `RDS PostgreSQL 17${f.dbHa ? ' Multi-AZ' : ''}, managed master password in Secrets Manager, Performance Insights` },
    ...(f.cache ? [{ component: 'Cache', resources: `ElastiCache for Valkey${f.cacheHa ? ' with automatic failover' : ''}, TLS and at-rest encryption` }] : []),
    { component: 'Object storage', resources: 'S3 bucket — versioned, encrypted, public access blocked' },
    ...(f.queue ? [{ component: 'Queue', resources: 'SQS queue with dead-letter queue' }] : []),
    ...(cloudfront ? [{ component: 'CDN', resources: 'CloudFront with origin access control for assets' }] : []),
    ...(f.waf ? [{ component: 'WAF', resources: `WAFv2 web ACL (${wafScope === 'CLOUDFRONT' ? 'CloudFront-scoped' : 'regional'}) with AWS managed rules and per-IP rate limiting` }] : []),
    { component: 'Security', resources: `${kms ? 'KMS customer-managed key, ' : ''}Secrets Manager, GuardDuty, Security Hub` },
    { component: 'Operations', resources: 'CloudWatch log groups and alarms, SNS alert topic' },
    ...(f.dr ? [{ component: 'Disaster recovery', resources: `Cross-region encrypted RDS read replica in ${ctx.drRegion}` }] : []),
  ];

  const notes: string[] = [];
  if (paasPublic) {
    notes.push('To match the proposal’s cost estimate (no NAT gateway), Fargate tasks run in public subnets with public IPs; their security group only admits the load balancer. Add NAT or VPC endpoints and switch to private subnets for stricter isolation.');
  }
  if (k8s) {
    notes.push('Install the AWS Load Balancer Controller (Helm) to provision ALBs from Kubernetes Ingress resources; the application role is pre-bound to service account `app/app` via EKS Pod Identity.');
  }
  if (cloudfront && alb) {
    notes.push('CloudFront connects to the ALB over HTTPS, so set `origin_domain_name` to a DNS name covered by the ALB certificate.');
  }
  if (serverless && f.waf && !f.cdn) {
    notes.push('AWS WAF cannot attach to API Gateway HTTP APIs, so the API is fronted by CloudFront to apply the web ACL.');
  }
  notes.push('GuardDuty and Security Hub are account-level services — remove them here if your organisation already manages them centrally.');
  notes.push('IAM Identity Center (SSO) is configured at the organisation level and is not created by this project.');

  return {
    files,
    prerequisites: ['AWS credentials with permission to create the resources (e.g. via `aws sso login`)'],
    requiredInputs: alb ? [{ name: 'certificate_arn', description: 'ACM certificate for the HTTPS listener, in the same region' }] : [],
    mapping,
    notes,
  };
}
