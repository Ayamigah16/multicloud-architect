# multicloud-architect

**Vendor-neutral cloud architecture proposals for independent consultants and engineers.**

Plug in a project's requirements — budget, scale, compliance, data residency and the client team's skills — and get 2–3 contrasting architecture options across **AWS, Google Cloud, Azure, Oracle Cloud (OCI) and DigitalOcean**. Each option comes with a bottom-up cost estimate, a security and compliance assessment with trade-offs and mitigations, an implementation plan, and a polished, client-ready proposal document.

What used to take an afternoon of calculators, spreadsheets and copy-paste takes a few minutes.

It runs as a **multi-tenant SaaS**:
- workspaces with teammates and roles;
- autosaved proposals with a dashboard;
- live client links with view tracking;
- Stripe subscriptions.

It also works self-hosted with billing switched off, and as a local-only **try-it** mode that needs no account.

## Features

- **20 candidate designs per proposal**: 5 providers × 4 operating models (serverless, managed containers, managed Kubernetes, VMs), each sized, priced, assessed and scored.
- **Hard constraints first**: providers lacking a required attestation (e.g. FedRAMP) or a region in the required geography are excluded and listed with the reason.
- **Options that actually differ**: a *recommended* design plus a *cost-optimised* option and a *portable*, *low-ops* or *alternative* option. Options are chosen for diversity of provider and operating model, and must be competitive (within 15 fit points of the best). Designs with only partial coverage of a required compliance framework are only offered when no fully covered design qualifies.
- **Transparent cost estimates**: line items for compute, ingress, database (with HA), cache, storage, CDN, egress, NAT, WAF, secrets/KMS, threat detection, logging, backups, DR, government-region premiums and support plans. Shows a planning range, annual run-rate and 1-year commitment pricing.
- **Security trade-offs, not just checkmarks**: compliance coverage per framework, the controls built into the design, strengths, and risk → mitigation tables drawn from the operating model, the provider and each framework.
- **Implementation estimate**: person-weeks, calendar weeks, phase plan and (optionally) professional-services fees from your day rate.
- **Client-ready outputs**:
  - **HTML**: self-contained, branded and print-optimised (A4) — use *Print → Save as PDF*. Includes an icon-based architecture diagram for every option.
  - **Markdown**: with Mermaid diagrams, for Notion, Confluence, GitHub or `pandoc` → DOCX.
  - **JSON**: the full proposal model, for your own templates or tooling.
- **Architecture canvas**: a draw.io-style interactive diagram for every option (see below), with PNG, SVG and draw.io export.
- **Terraform for every option**: a ready-to-review Terraform project per design, sized from the proposal, previewable in the app and downloadable as a zip (see below).
- **SaaS workspace**:
  - **Accounts:** sign-up and sign-in, password reset, workspaces, teammate invitations with roles (owner / admin / member), and an audit log.
  - **Proposals:** a dashboard with status tracking (draft → sent → won / lost), search and templates, and autosave with conflict detection.
  - **Sharing and billing:** read-only client links with view counts, and Stripe subscriptions (Starter / Pro / Team).
  - **Data rights:** export your data and delete your account.
- **Try without an account**: `/try` runs the full editor with everything kept in the browser's local storage. It's also the automatic fallback if the static site is served without the API.

## Quick start

Requires Node.js 22+.

```bash
npm install

# App + API with an embedded Postgres (PGlite) — no database or other services to install
npm run dev                      # http://localhost:5173  (emails are printed in the api log)

# CLI
npm run cli -- init my-client.json           # starter requirements file
npm run cli -- generate my-client.json -o out -f html,md,json
npm run cli -- generate examples/healthcare-saas.json
npm run cli -- generate my-client.json -f svg,drawio   # diagrams only
npm run cli -- generate my-client.json -f terraform    # one Terraform project per option
npm run cli -- providers                     # compliance coverage matrix
```

`npm run build` produces the web app (`dist/web/`), the API server (`dist/server.js`, serves the web app too) and a standalone CLI (`dist/cli.js`). `npm start` runs the server.

### Example scenarios

| File | Scenario |
| --- | --- |
| `examples/startup-mvp.json` | Lean marketplace MVP: spiky traffic, $600/month, no ops staff |
| `examples/healthcare-saas.json` | Patient portal: HIPAA + SOC 2, US residency, 99.95% |
| `examples/eu-fintech.json` | Payments API: PCI DSS + GDPR + ISO 27001, EU residency, 99.99% multi-region |

All three are also available as templates under **+ New proposal**, and from **More ▾** in the editor.

## Architecture canvas

Each option has an interactive diagram. Open it from **Architecture canvas** in the results panel, or by clicking an option's thumbnail.

- **Draw.io-style layout.** Services sit inside nested containers (provider cloud › primary region › private network), plus security & operations, third-party services and any disaster-recovery region. Edges are labelled (HTTPS, SQL · TLS, Jobs, Async replication…).
- **Costs on the canvas.** Each component shows its estimated monthly cost. Select it to see the line items, sizing, role and placement. Costs that don't belong to one box (data transfer, support plan) are listed separately.
- **Editing.**
  - Drag to rearrange; containers resize to fit.
  - Rename labels, add sticky notes, and drag between connection dots to add a link.
  - Press Delete to hide a component or link. Hiding a pass-through component such as a CDN or WAF reconnects its neighbours.
  - Ctrl/⌘+Z undoes; **Reset layout** restores the generated design.
- **Saved edits.** Edits are kept per option in the browser, survive changes to the requirements, and are used in the proposal preview, PDF and HTML download.
- **Export.**
  - **PNG** (2×) and **SVG** for the current option.
  - **Open in draw.io**: a `.drawio` file with one page per option, which opens in [app.diagrams.net](https://app.diagrams.net) or draw.io Desktop for further editing.

### Icons

The app uses its own icon set, a consistent style across all five providers: white glyphs on tiles coloured by service category (compute, networking, databases, storage, integration, security, operations). It follows the visual language of the major cloud icon libraries without copying vendor artwork.

The **draw.io export** references draw.io's own built-in libraries for the **official AWS and Azure icons** (`mxgraph.aws4.*` stencils with AWS Cloud / Region / VPC groups, and `img/lib/azure2/*`). The vendor icons therefore appear without being bundled here. Every name was checked against the draw.io source, and `tests/diagram.test.ts` keeps them on an allow-list. draw.io has no named stencils for Google Cloud, OCI or DigitalOcean, so those nodes embed this project's icons. You can swap in draw.io's GCP library icons after opening the file.

## Terraform

Every option can be exported as a standalone Terraform project. Open **Terraform** in the results panel (or **Terraform code** on an option card) to browse the files with syntax highlighting, copy or download single files, or download a zip of one option or all of them. The CLI writes the same projects with `-f terraform`.

Each project contains `versions.tf`, `providers.tf`, `variables.tf`, `main.tf`, `network.tf`, `compute.tf`, `data.tf`, `edge.tf`, `security.tf`, `observability.tf`, `dr.tf` when needed, `outputs.tf`, `terraform.tfvars.example`, and a README. The README maps each architecture component to its resources and lists the required inputs and provider-specific caveats.

| Provider | Provider version | Compute patterns |
| --- | --- | --- |
| AWS | `hashicorp/aws ~> 6.0` | Lambda + API Gateway · ECS on Fargate + ALB · EKS · EC2 Auto Scaling + ALB |
| Google Cloud | `hashicorp/google ~> 8.0` (+ `google-beta` for API Gateway) | Cloud Run functions · Cloud Run · GKE Standard · regional MIG + global LB |
| Azure | `hashicorp/azurerm ~> 5.0` | Flex Consumption Functions + API Management · Container Apps · AKS · VM Scale Sets + Application Gateway |
| OCI | `oracle/oci ~> 9.0` | Functions + API Gateway · Container Instances + LB · OKE · instance pools + LB |
| DigitalOcean | `digitalocean/digitalocean ~> 2.0` | App Platform functions · App Platform · DOKS · Droplet autoscale pool + LB |

**What the code reflects from the proposal:**
- **Sizing:** instance types, node counts and autoscaling bounds, database tier and storage, cache size. These are variables with the proposal's values as defaults.
- **High availability:** multi-zone databases, cache replicas, zone-spread compute.
- **Edge:** CDN and WAF where the design has them.
- **Regulated controls:** customer-managed keys, flow logs, extended log retention and stricter backup retention.
- **Disaster recovery:** a cross-region database replica, or cross-region backup copies on OCI.

Secrets are handled the way each provider prefers: RDS-managed passwords, Vault-generated passwords on OCI, and Key Vault / Secret Manager elsewhere.

**How it is verified.** During development, every provider × operating model × feature combination was checked with `terraform init`, `terraform validate` and `terraform fmt -check`, using Terraform 1.16 and the provider versions above. The combinations covered minimal, full, regulated + DR, WAF-without-CDN and hostile-input cases. That run isn't part of `npm test`, because it needs Terraform and about 2 GB of provider plugins. The unit tests instead check, without Terraform:
- that the formatter matches real `terraform fmt` output;
- that every `var.*`, `local.*`, resource and data reference resolves;
- that brackets balance;
- that user-supplied text (project or client names) can never become live HCL interpolation.

`validate` checks structure and types, not whether SKUs exist in your region or whether your account has quota. Always run `terraform plan` and review it before applying.

## Running it as a SaaS

### Deploy with Docker Compose

```bash
cp .env.example .env        # set APP_URL, POSTGRES_PASSWORD, email, and optionally Stripe
docker compose up -d --build
```

This starts the app and PostgreSQL 17, with data on a named volume. Database migrations run automatically at startup. Put a TLS-terminating reverse proxy or load balancer in front of port 8080, and set `TRUST_PROXY=true`.

The image is multi-stage: production dependencies only, it runs as the unprivileged `node` user, and it has a `HEALTHCHECK`. Any container platform that runs a Dockerfile can host it (ECS, Cloud Run, Azure Container Apps, Fly.io, Render and so on). Point `DATABASE_URL` at a managed PostgreSQL.

### Configuration

All settings are environment variables, validated at startup. The server refuses to start with an unsafe production configuration, such as an `http://` URL or the log-only mailer. See `.env.example`.

| Variable | Purpose |
| --- | --- |
| `APP_URL` | Public URL. Sets cookie `Secure`, the CSRF origin check and links in emails. Must be `https://` in production. |
| `DATABASE_URL` | `postgres://…` in production. `pglite:<dir>` gives an embedded single-node Postgres (development, demos). |
| `MAIL_DRIVER`, `RESEND_API_KEY`, `MAIL_FROM` | Transactional email (password resets, invitations) via [Resend](https://resend.com). `log` prints emails (development only). |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRICE_PRO`, `STRIPE_PRICE_TEAM` | Billing. Leave all empty for self-hosted mode: every feature unlocked, no pricing shown. |
| `TRUST_PROXY` | Use `X-Forwarded-For` for client IPs (rate limits, audit log) behind a proxy. |
| `SESSION_TTL_DAYS`, `LOG_LEVEL`, `PORT` | Optional tuning. |

### Plans and billing

Plans are defined in `src/core/plans.ts`, which both the server and UI read. The displayed prices are placeholders; Stripe prices are what customers pay.

| | Starter (free) | Pro | Team |
| --- | --- | --- | --- |
| Proposals / month | 3 | Unlimited | Unlimited |
| Seats | 1 | 1 | 10 |
| Terraform export | — | ✓ | ✓ |
| Your branding on client links, no footer | — | ✓ | ✓ |

To enable billing:
1. In Stripe, create two recurring prices and set their IDs as `STRIPE_PRICE_PRO` and `STRIPE_PRICE_TEAM`.
2. Add a webhook endpoint for `https://<APP_URL>/api/billing/webhook` with the events `checkout.session.completed` and `customer.subscription.created`, `.updated` and `.deleted`.
3. Enable the Customer Portal in Stripe so customers can change plans, update cards and cancel.

Upgrades go through Stripe Checkout. Webhooks are signature-verified, checked against a 5-minute replay window, and processed idempotently.

### Security model

- **Authentication:**
  - Passwords are hashed with scrypt (N=2¹⁷) and checked in constant time.
  - Unknown emails still run a hash, so response timing doesn't reveal which accounts exist.
  - Sessions are random 256-bit tokens in `HttpOnly`, `SameSite=Lax` cookies (`__Host-` prefixed and `Secure` over HTTPS); only their SHA-256 hashes are stored.
  - A password reset or change signs out the user's other sessions.
- **Tenancy:** every query is scoped to the session's workspace. IDs from another workspace return 404, and malformed IDs never reach the database.
- **CSRF:** state-changing requests must come from `APP_URL`'s origin and carry a JSON content type.
- **Rate limits:** sign-in, sign-up and reset requests are limited per IP and per account; the API and client links are limited per user or IP.
- **Headers:** a strict CSP (`script-src 'self'`), `frame-ancestors 'none'`, HSTS over HTTPS, `nosniff` and a permissions policy.
- **Client links:** pages are static documents under `default-src 'none'` (no scripts at all), marked `noindex` and never cached. Tokens are 256-bit, revocable, and kept out of the request logs.
- **Audit log:** sign-ins, failed sign-ins, password events, member changes, sharing and billing actions, visible to workspace admins.

### Operations

- **Health:** `GET /healthz` (liveness) and `GET /readyz` (checks the database).
- **Logs:** structured JSON on stdout, one line per request, with a request ID (also returned as `X-Request-Id`).
- **Shutdown:** graceful on `SIGTERM`.
- **Backups:** use your managed PostgreSQL's backups, or `pg_dump` the compose volume.
- **Scaling out:** the app is stateless apart from the database, but rate limits are kept in memory per instance. Behind several replicas, move them to a shared store (Redis), or accept per-instance limits.

## Requirements file

Every field is optional — anything omitted falls back to the defaults in `src/core/requirements.ts`. Run `mca init` to see the full shape.

| Section | Key fields |
| --- | --- |
| `project` | `name`, `client`, `summary` (goes into the executive summary), `workloadType` |
| `consultant` | `name`, `company`, `email`, `dailyRateUsd` (0 hides fees) |
| `scale` | `monthlyActiveUsers`, `peakRps`, `trafficPattern` (`steady` / `business_hours` / `spiky`), `availabilityTarget` (99.5 / 99.9 / 99.95 / 99.99), `multiRegion` |
| `data` | `databaseGb`, `objectStorageGb`, `monthlyEgressGb` |
| `features` | `cdn`, `cache`, `asyncProcessing` |
| `budget` | `monthlyUsd`, `implementationUsd` |
| `compliance` | `frameworks` (`hipaa`, `pci_dss`, `soc2`, `iso27001`, `gdpr`, `fedramp`), `dataResidency`, `waf` |
| `team` | `providerSkills` and `techSkills` (0 none – 3 expert), `opsCapacity`, `size` |
| `preferences` | `priorities` (1–5 for cost, security, teamFit, portability, speed), `preferredProviders`, `excludedProviders`, `excludedPatterns`, `optionCount` (2 or 3) |
| `branding` | `accentColor` (hex) |

## How it works

```
requirements ──► validate & fill defaults (zod)
             ──► hard constraints (exclusions, residency, attestations)
             ──► for each provider × pattern:
                   size workload ─► estimate cost ─► assess security ─► score
             ──► select 2–3 contrasting options
             ──► narrative (rationale, pros/cons, effort) ──► HTML / Markdown / JSON
```

| Module | Responsibility |
| --- | --- |
| `src/core/catalog/providers.ts` | Provider profiles: indicative prices, service names, compliance attestations, regions, support tiers, security strengths and trade-offs |
| `src/core/catalog/patterns.ts` | Operating-model profiles: ops burden, lock-in, shared-responsibility model, security trade-offs |
| `src/core/sizing.ts` | Capacity model: vCPUs from peak load, nodes/instances by traffic shape, DB tier, HA, logs, NAT, WAF |
| `src/core/cost.ts` | Line-item monthly costs, planning range, commitment savings, support plan |
| `src/core/security.ts` | Security score, controls, compliance coverage and trade-offs |
| `src/core/scoring.ts` | Six 0–100 scores and the priority-weighted overall fit |
| `src/core/engine.ts` | Orchestration, option selection and narrative |
| `src/diagram/` | Diagram model and auto-layout, icon set, static SVG renderer and draw.io exporter |
| `src/document/` | HTML, Markdown (with Mermaid) and JSON proposal renderers |
| `src/server/` | API server (Hono): auth, workspaces, proposals, client links, Stripe billing, migrations, security middleware |
| `src/core/plans.ts` | Plans and entitlements shared by server and UI |
| `src/web/pages/`, `src/web/lib/` | Landing, auth, dashboard, editor and settings pages; API client, router, session, UI primitives |
| `src/web/canvas/` | Interactive architecture canvas (React Flow), loaded on demand |
| `src/iac/` | Terraform generators (one per provider), shared context, `terraform fmt`-compatible formatter |
| `src/web/terraform/` | Terraform viewer with HCL highlighting and zip export, loaded on demand |
| `src/web/` | React UI |
| `src/cli/` | Command-line interface |

### Scoring

Each design gets six scores, each 0–100:

- **Cost**: 70% budget fit, 30% relative to the other candidates.
- **Security & compliance**: attestation coverage, native security tooling and the operating model's attack surface.
- **Team fit**: provider skill, operating-model skill, and ops capacity vs. ops burden.
- **Portability**
- **Speed to market**
- **Scale fit**: how well the operating model suits the traffic shape and volume.

The overall fit is a weighted average using the client's 1–5 priorities, plus a fixed weight of 3 for scale fit. Limited compliance coverage costs 5 points per framework; preferred providers get +5.

## Keeping prices current

All prices are **indicative on-demand list prices** (USD, US East or nearest equivalent) in `src/core/catalog/providers.ts`, and are stamped with `PRICING_AS_OF`. They're good enough to compare options at proposal stage, but they are not quotes. Before the client commits, check the chosen option with the provider's own calculator. To refresh prices:

1. Update the figures in each provider's `pricing` block (each field is documented in `ProviderPricing`).
2. Bump `PRICING_AS_OF`.
3. Run `npm test`.

To add a provider (e.g. Akamai/Linode or Hetzner), add its ID to `PROVIDER_IDS` in `src/core/types.ts` and a matching profile to `PROVIDERS`. TypeScript will flag every place that needs an entry.

## Development

```bash
npm run dev          # app on :5173, API on :8787 with embedded Postgres in ./data/dev
npm run typecheck
npm test             # engine, documents, diagrams, Terraform, API (on PGlite) and CLI
TEST_DATABASE_URL=postgres://user:pass@localhost:5432/db npx vitest run tests/server   # API suite on real PostgreSQL
```

The API tests exercise sign-up and sign-in, password reset, tenancy isolation, CSRF, rate limits, plan limits, Stripe webhooks (including forged and replayed ones), client links, invitations and account deletion. CI (`.github/workflows/ci.yml`) also runs them against PostgreSQL 17 and builds the Docker image.

```bash
npm run typecheck   # strict TypeScript
npm test            # vitest: engine, costing, documents, CLI
npm run build
```

## Limitations

- **Not included, needed before a public launch:** terms of service and privacy policy pages; email verification at sign-up (invitations do check the address); single sign-on (Google, Microsoft, SAML); two-factor authentication.
- **Terraform paywall:** Terraform is generated in the browser, so the Pro-plan gate on it is a UI gate. Proposal quotas, seats and client-link branding are enforced by the server.
- **Rate limits:** kept in memory per server instance (see Operations).

- The Terraform projects are reviewed starting points, not turnkey deployments. They do not create DNS records, CI/CD pipelines, application code or organisation-level landing zones, and a few inputs (TLS certificates, SSH keys, project/subscription IDs) must be supplied. Canvas edits (hidden or renamed boxes) do not change the generated Terraform.
- Connections you draw yourself use simple orthogonal routing and can pass behind other components; move a component to clear the path. Generated connections always have clear lanes; a layout test checks this for every provider, operating model and feature set.
- Canvas edits live in the browser's local storage and are not included in **Save inputs**.
- Costs are in USD only and are priced for one reference region.
- The capacity model is a heuristic tuned for typical web/API workloads. It is not a substitute for load testing, and the proposal's assumptions appendix says so.
- Compliance statements reflect provider attestations only. Achieving compliance remains a shared responsibility.
