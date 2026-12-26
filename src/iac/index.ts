import type { ArchitectureOption, Proposal } from '../core/engine';
import { usd } from '../core/format';
import type { Requirements } from '../core/requirements';
import type { ProviderId } from '../core/types';
import { generateAws } from './aws';
import { generateAzure } from './azure';
import { buildContext, type IacContext, type TerraformFile, type TerraformProject } from './context';
import { generateDigitalOcean } from './digitalocean';
import { generateGcp } from './gcp';
import { formatHcl, slug } from './hcl';
import { generateOci } from './oci';

export type { TerraformFile, TerraformProject } from './context';
export { formatHcl } from './hcl';

/** What a provider generator returns: raw files plus facts for the README. */
export interface GeneratedFiles {
  files: Record<string, string>;
  /** Shell commands / tools the operator needs before `terraform apply`. */
  prerequisites: string[];
  /** Variables without defaults that must be supplied. */
  requiredInputs: { name: string; description: string }[];
  /** Architecture component → Terraform resources implementing it. */
  mapping: { component: string; resources: string }[];
  /** Provider-specific caveats and manual steps. */
  notes: string[];
}

const GENERATORS: Record<ProviderId, (ctx: IacContext) => GeneratedFiles> = {
  aws: generateAws,
  gcp: generateGcp,
  azure: generateAzure,
  oci: generateOci,
  digitalocean: generateDigitalOcean,
};

/** Generates a self-contained Terraform project implementing one architecture option. */
export function generateTerraform(option: ArchitectureOption, req: Requirements): TerraformProject {
  const ctx = buildContext(option, req);
  const out = GENERATORS[option.provider.id](ctx);
  const files: TerraformFile[] = Object.entries(out.files)
    .filter(([, content]) => content.trim().length > 0)
    .map(([path, content]) => ({ path, content: path.endsWith('.tf') ? formatHcl(content) : content }));
  const resourceCount = files
    .filter((f) => f.path.endsWith('.tf'))
    .reduce((n, f) => n + (f.content.match(/^resource "/gm)?.length ?? 0), 0);
  files.push({ path: 'README.md', content: readme(ctx, out, resourceCount) });
  files.sort((a, b) => fileOrder(a.path) - fileOrder(b.path) || a.path.localeCompare(b.path));
  return {
    name: `option-${option.letter.toLowerCase()}-${slug(`${option.provider.shortName}-${option.pattern.name}`, 40)}`,
    title: `Option ${option.letter} — ${option.title}`,
    provider: option.provider.id,
    pattern: option.pattern.id,
    files,
    resourceCount,
  };
}

/** One project per proposed option. */
export function generateTerraformForProposal(p: Proposal): TerraformProject[] {
  return p.options.map((o) => generateTerraform(o, p.requirements));
}

const ORDER = ['README.md', 'versions.tf', 'providers.tf', 'variables.tf', 'main.tf', 'network.tf', 'compute.tf', 'data.tf', 'edge.tf', 'security.tf', 'observability.tf', 'dr.tf', 'outputs.tf', 'terraform.tfvars.example'];
function fileOrder(path: string): number {
  const i = ORDER.indexOf(path);
  return i === -1 ? ORDER.length + (path.includes('/') ? 1 : 0) : i;
}

function readme(ctx: IacContext, out: GeneratedFiles, resourceCount: number): string {
  const o = ctx.option;
  const r = ctx.req;
  const lines: string[] = [];
  lines.push(`# ${r.project.name} — Option ${o.letter}: ${o.title}`);
  lines.push('');
  lines.push(
    `Terraform starter for the **${o.roleTitle.toLowerCase()}** design proposed to ${r.project.client}: ${o.pattern.summary} Estimated run cost **${usd(
      o.cost.monthly,
    )}/month** (planning range ${usd(o.cost.monthlyLow)}–${usd(o.cost.monthlyHigh)}).`,
  );
  lines.push('');
  lines.push(
    `This project defines **${resourceCount} resources** sized from the proposal. It is a reviewed starting point, not a turnkey deployment: read the notes below, run \`terraform plan\`, and have the change reviewed before applying to a production account.`,
  );
  lines.push('');
  lines.push('## Architecture → Terraform');
  lines.push('');
  lines.push('| Component | Resources |');
  lines.push('| --- | --- |');
  for (const m of out.mapping) lines.push(`| ${m.component} | ${m.resources} |`);
  lines.push('');
  lines.push('## Prerequisites');
  lines.push('');
  lines.push('- Terraform ≥ 1.6 (or OpenTofu ≥ 1.6)');
  for (const p of out.prerequisites) lines.push(`- ${p}`);
  lines.push('');
  lines.push('## Usage');
  lines.push('');
  lines.push('```bash');
  lines.push('cp terraform.tfvars.example terraform.tfvars   # then fill in the required values');
  lines.push('terraform init');
  lines.push('terraform plan -out tfplan');
  lines.push('terraform apply tfplan');
  lines.push('```');
  lines.push('');
  lines.push('Configure a remote state backend (with locking and encryption) before more than one person runs this.');
  lines.push('');
  if (out.requiredInputs.length) {
    lines.push('## Required inputs');
    lines.push('');
    lines.push('| Variable | Description |');
    lines.push('| --- | --- |');
    for (const v of out.requiredInputs) lines.push(`| \`${v.name}\` | ${v.description} |`);
    lines.push('');
  }
  lines.push('## Sizing from the proposal');
  lines.push('');
  lines.push(`- Region: \`${ctx.region}\`${ctx.flags.dr ? `, disaster recovery in \`${ctx.drRegion}\`` : ''}`);
  lines.push(`- Application tier: ${o.sizing.compute.detail}`);
  lines.push(`- Database: ${o.sizing.db.label}, ${ctx.db.storageGb} GB, ${ctx.flags.dbHa ? 'high availability' : 'single zone'}, ${ctx.db.backupDays}-day backups`);
  if (ctx.flags.cache) lines.push(`- Cache: ~${6 * ctx.cacheSize} GB${ctx.flags.cacheHa ? ' with replica' : ''}`);
  lines.push(`- Log retention: ${ctx.logRetentionDays} days`);
  lines.push('');
  lines.push('All sizing values are variables with these defaults — adjust them in `terraform.tfvars`. Instance and SKU names reflect the proposal; confirm availability in your region.');
  lines.push('');
  const notes = [ctx.regionNote, ...out.notes].filter(Boolean) as string[];
  if (notes.length) {
    lines.push('## Notes');
    lines.push('');
    for (const n of notes) lines.push(`- ${n}`);
    lines.push('');
  }
  lines.push('## Not included');
  lines.push('');
  lines.push('- DNS records and custom domains (outputs give you the endpoints to point records at)');
  lines.push('- Application code, container images and CI/CD pipelines');
  lines.push('- Organisation-level landing zone (accounts/projects, SSO, guardrail policies)');
  lines.push('');
  lines.push(`_Generated by multicloud-architect from proposal ${r.project.name} (${r.project.client}). Review before use._`);
  return `${lines.join('\n')}\n`;
}
