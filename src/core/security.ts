import type { ProviderProfile } from './catalog/providers';
import type { PatternProfile } from './catalog/patterns';
import type { Requirements } from './requirements';
import type { Sizing } from './sizing';
import { COMPLIANCE_LABELS, type ComplianceFramework, type ComplianceStatus } from './types';

export interface SecurityTradeoff {
  risk: string;
  mitigation: string;
}

export interface ComplianceCoverage {
  framework: ComplianceFramework;
  label: string;
  status: ComplianceStatus;
  note: string;
}

export interface SecurityAssessment {
  score: number;
  rating: 'Strong' | 'Good' | 'Adequate' | 'Weak';
  strengths: string[];
  tradeoffs: SecurityTradeoff[];
  controls: string[];
  compliance: ComplianceCoverage[];
  sharedResponsibility: string;
}

const COVERAGE_POINTS: Record<ComplianceStatus, number> = { full: 100, limited: 45, none: 0 };

const FRAMEWORK_TRADEOFFS: Record<ComplianceFramework, SecurityTradeoff> = {
  hipaa: {
    risk: 'HIPAA requires a signed BAA and restricting PHI to HIPAA-eligible services.',
    mitigation: 'Execute the BAA before onboarding PHI and enforce an allow-list of eligible services via policy.',
  },
  pci_dss: {
    risk: 'Every system connected to the cardholder data environment (CDE) falls into PCI scope.',
    mitigation: 'Tokenise card data through a PCI-compliant payment processor to keep scope near SAQ A, and segment the CDE.',
  },
  soc2: {
    risk: 'SOC 2 audits need continuous evidence that controls operate, not just exist.',
    mitigation: 'Feed cloud audit logs into a compliance-automation platform (e.g. Vanta, Drata) from day one.',
  },
  iso27001: {
    risk: 'ISO 27001 requires a documented ISMS with risk treatment covering the cloud estate.',
    mitigation: 'Map provider controls to Annex A and keep the asset inventory generated from IaC.',
  },
  gdpr: {
    risk: 'Personal data must stay within approved jurisdictions and sub-processors must be tracked.',
    mitigation: 'Pin data stores to approved regions, sign the provider DPA and maintain records of processing.',
  },
  fedramp: {
    risk: 'FedRAMP workloads must run inside the authorised boundary, which offers fewer services at higher prices.',
    mitigation: 'Validate every service against the provider FedRAMP marketplace listing before design sign-off.',
  },
};

export function assessSecurity(
  req: Requirements,
  provider: ProviderProfile,
  pattern: PatternProfile,
  sizing: Sizing,
): SecurityAssessment {
  const frameworks = req.compliance.frameworks;
  const compliance: ComplianceCoverage[] = frameworks.map((f) => ({
    framework: f,
    label: COMPLIANCE_LABELS[f],
    status: provider.compliance[f].status,
    note: provider.compliance[f].note,
  }));

  const coverage =
    compliance.length === 0 ? 100 : compliance.reduce((sum, c) => sum + COVERAGE_POINTS[c.status], 0) / compliance.length;
  const score = clamp(Math.round(0.45 * coverage + 0.55 * provider.securityTooling + pattern.securityAdjustment));
  const rating = score >= 85 ? 'Strong' : score >= 72 ? 'Good' : score >= 58 ? 'Adequate' : 'Weak';

  const s = provider.services;
  const controls: string[] = [
    sizing.regulated
      ? `Encryption at rest with customer-managed keys (${s.secrets}); TLS 1.2+ in transit`
      : 'Encryption at rest (provider-managed keys) and TLS 1.2+ in transit',
    `Workforce identity, SSO and MFA via ${s.identity}`,
  ];
  if (sizing.waf.required) controls.push(`Web application firewall: ${s.waf}`);
  if (sizing.nat.required) controls.push(`Private subnets with no public IPs on workloads; outbound via ${s.nat}`);
  controls.push(`Centralised logging in ${s.logging}${sizing.regulated ? ' with ≥1-year audit retention' : ''}`);
  controls.push(`Threat detection and posture management: ${s.posture}`);
  if (pattern.id === 'vm' || pattern.id === 'kubernetes') controls.push(`Automated OS patching: ${s.patching}`);
  controls.push('Automated, encrypted database backups with point-in-time recovery');
  controls.push(`All infrastructure defined in ${s.iac} with policy checks in CI`);

  const tradeoffs: SecurityTradeoff[] = [...pattern.security.tradeoffs, ...provider.security.tradeoffs];
  for (const c of compliance) {
    if (c.status === 'limited') {
      tradeoffs.unshift({
        risk: `${provider.shortName} has limited ${c.label} coverage: ${c.note}`,
        mitigation: `Confirm product-level ${c.label} scope in writing with ${provider.shortName} before committing, or keep in-scope data with a compliant third party.`,
      });
    }
    tradeoffs.push(FRAMEWORK_TRADEOFFS[c.framework]);
  }

  return {
    score,
    rating,
    strengths: [...pattern.security.strengths, ...provider.security.strengths],
    tradeoffs,
    controls,
    compliance,
    sharedResponsibility: pattern.sharedResponsibility,
  };
}

function clamp(n: number, lo = 0, hi = 100): number {
  return Math.min(hi, Math.max(lo, n));
}
