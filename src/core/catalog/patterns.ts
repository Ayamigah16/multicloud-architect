import type { PatternId, TechSkill } from '../types';

export interface PatternProfile {
  id: PatternId;
  name: string;
  summary: string;
  /** Primary skill the team needs to run this pattern well. */
  skill: TechSkill;
  /** 1 (minimal) – 4 (significant) recurring operational effort. */
  opsBurden: number;
  lockIn: 'Low' | 'Medium' | 'High';
  /** 0–100 */
  portability: number;
  /** 0–100 base speed-to-market. */
  speed: number;
  /** Adjustment to the security score reflecting attack surface owned by the client. */
  securityAdjustment: number;
  /** Base implementation effort in person-weeks before add-ons. */
  baseEffortWeeks: number;
  sharedResponsibility: string;
  security: {
    strengths: string[];
    tradeoffs: { risk: string; mitigation: string }[];
  };
}

export const PATTERNS: Record<PatternId, PatternProfile> = {
  serverless: {
    id: 'serverless',
    name: 'Serverless functions',
    summary:
      'Event-driven functions behind a managed API gateway with fully managed data services. No servers to provision; you pay per request.',
    skill: 'serverless',
    opsBurden: 1,
    lockIn: 'High',
    portability: 25,
    speed: 88,
    securityAdjustment: 5,
    baseEffortWeeks: 4,
    sharedResponsibility:
      'The provider secures and patches the runtime, OS and hardware. The client owns function code, dependencies, IAM permissions, data classification and configuration.',
    security: {
      strengths: [
        'No servers or operating systems to patch — the provider owns runtime patching.',
        'Per-function IAM roles keep the blast radius of a compromised component small.',
        'Short-lived execution environments make attacker persistence difficult.',
      ],
      tradeoffs: [
        {
          risk: 'IAM sprawl: many functions, each with its own role, drift towards over-permissioned policies.',
          mitigation: 'Define roles in IaC, lint policies in CI (e.g. Checkov) and run periodic access reviews.',
        },
        {
          risk: 'Event-injection and vulnerable dependencies in function code become the main attack vector.',
          mitigation: 'Validate every event payload and run dependency (SCA) scanning in the pipeline.',
        },
        {
          risk: 'Fewer network-level controls and less visibility than VPC-hosted compute.',
          mitigation: 'Attach functions to a private network for data access and centralise logs and traces.',
        },
      ],
    },
  },
  container_paas: {
    id: 'container_paas',
    name: 'Managed containers',
    summary:
      'Containerised services on a fully managed container platform with autoscaling, managed TLS and rolling deployments — no cluster to operate.',
    skill: 'containers',
    opsBurden: 1.5,
    lockIn: 'Medium',
    portability: 65,
    speed: 92,
    securityAdjustment: 3,
    baseEffortWeeks: 4,
    sharedResponsibility:
      'The provider secures the host OS and orchestration layer. The client owns container images, application code, network exposure, IAM and data.',
    security: {
      strengths: [
        'The provider patches the host OS and orchestration layer.',
        'Immutable container images give reproducible, scannable deployments with instant rollback.',
        'Managed TLS certificates and built-in autoscaling reduce configuration risk.',
      ],
      tradeoffs: [
        {
          risk: 'Container image supply-chain risk (vulnerable base images, unsigned artefacts).',
          mitigation: 'Scan images in CI, sign them (Sigstore/cosign) and use minimal base images.',
        },
        {
          risk: 'Less control over network topology and host hardening than VMs or Kubernetes.',
          mitigation: 'Use private ingress or VPC connectors for data access and a WAF at the edge.',
        },
      ],
    },
  },
  kubernetes: {
    id: 'kubernetes',
    name: 'Managed Kubernetes',
    summary:
      'Containerised services on a managed Kubernetes cluster with GitOps delivery. The most portable option across clouds, with the highest operational ownership.',
    skill: 'kubernetes',
    opsBurden: 4,
    lockIn: 'Low',
    portability: 95,
    speed: 55,
    securityAdjustment: -3,
    baseEffortWeeks: 7,
    sharedResponsibility:
      'The provider runs the control plane. The client owns worker nodes (patching and upgrades), cluster configuration, RBAC, network policies, workloads and data.',
    security: {
      strengths: [
        'Network policies, Pod Security Standards and namespaces allow fine-grained workload isolation.',
        'Mature policy-as-code ecosystem (OPA Gatekeeper, Kyverno) for preventive controls.',
        'Security tooling and runbooks carry over unchanged between clouds.',
      ],
      tradeoffs: [
        {
          risk: 'Large configuration surface — RBAC, admission control, secrets and ingress misconfigurations are the leading cause of incidents.',
          mitigation: 'Apply the CIS Kubernetes Benchmark, enforce policy-as-code and enable managed node auto-upgrades.',
        },
        {
          risk: 'Cluster and node upgrades are a recurring obligation (roughly every 3–4 months).',
          mitigation: 'Schedule upgrade windows and use blue/green node pools to cut over safely.',
        },
        {
          risk: 'Requires in-house Kubernetes security expertise to operate safely.',
          mitigation: 'Budget for training or a managed-service retainer for the first 6–12 months.',
        },
      ],
    },
  },
  vm: {
    id: 'vm',
    name: 'Virtual machines',
    summary:
      'Autoscaling groups of hardened virtual machines behind a load balancer. A familiar model that suits lift-and-shift and licensed software.',
    skill: 'linux',
    opsBurden: 3,
    lockIn: 'Low',
    portability: 80,
    speed: 65,
    securityAdjustment: -8,
    baseEffortWeeks: 5,
    sharedResponsibility:
      'The provider secures the hypervisor and physical infrastructure. The client owns the guest OS (patching, hardening, agents), middleware, application, network configuration and data.',
    security: {
      strengths: [
        'Full control over OS hardening, host-based agents and network segmentation.',
        'A familiar model for auditors that maps cleanly onto traditional control frameworks.',
      ],
      tradeoffs: [
        {
          risk: 'OS patching and vulnerability management are fully owned by the team.',
          mitigation: 'Automate patching with the provider patch service and rebuild golden images monthly.',
        },
        {
          risk: 'Larger attack surface: long-lived hosts and SSH/RDP access paths.',
          mitigation: 'No public IPs, session-manager or bastion-based access only, CIS-hardened images.',
        },
        {
          risk: 'Configuration drift between hosts over time.',
          mitigation: 'Treat VMs as immutable: bake images with Packer and deploy only through IaC.',
        },
      ],
    },
  },
};
