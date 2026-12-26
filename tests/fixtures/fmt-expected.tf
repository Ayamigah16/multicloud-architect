resource "x" "y" {
  name          = "a"
  instance_type = "b"
  tags = {
    Name      = "x"
    LongerKey = "y"
  }
  after_obj = 1
  z         = 2
  policy = jsonencode({
    Version = "2012"
    Statement = [{
      Effect = "Allow"
      Action = ["s3:GetObject"]
    }]
  })
  q = 3
  list = [
    "a",
    "b",
  ]
  k = 4
  # comment {
  much_longer_key = 5
  x               = 6

  block {
    a   = 1
    bbb = "${var.a}-{x}"
  }
  c  = [for s in var.x : s.id]
  dd = "${var.a}-x"
}

locals {
  common_tags = merge(var.tags, {
    Project = var.project
  })
  n   = 1
  env = { for k, v in local.app_env : k => tostring(v) }
}

resource "aws_lb_listener" "x" {
  default_action {
    type = "redirect"

    redirect {
      port        = "443"
      status_code = "HTTP_301"
    }
  }
}
