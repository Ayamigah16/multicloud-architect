import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { generateProposal } from '../src/core/engine';
import { PATTERN_IDS, PROVIDER_IDS, type PatternId, type ProviderId } from '../src/core/types';
import { formatHcl, str } from '../src/iac/hcl';
import { generateTerraform, generateTerraformForProposal, type TerraformProject } from '../src/iac/index';
import { highlight } from '../src/web/terraform/highlight';
import { EXAMPLE_NAMES, FIXED_NOW, example } from './helpers';

const fixture = (name: string) => readFileSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url)), 'utf8');

const FEATURE_SETS: Record<string, Record<string, unknown>> = {
  minimal: { features: { cdn: false, cache: false, asyncProcessing: false }, scale: { availabilityTarget: 99.5 } },
  full: { features: { cdn: true, cache: true, asyncProcessing: true }, compliance: { waf: true } },
  regulated_dr: {
    features: { cdn: true, cache: true, asyncProcessing: true },
    compliance: { frameworks: ['hipaa', 'soc2'], dataResidency: 'eu' },
    scale: { availabilityTarget: 99.99 },
  },
};

function project(provider: ProviderId, pattern: PatternId, extra: Record<string, unknown> = {}): TerraformProject {
  const p = generateProposal(
    {
      ...extra,
      preferences: {
        excludedProviders: PROVIDER_IDS.filter((id) => id !== provider),
        excludedPatterns: PATTERN_IDS.filter((id) => id !== pattern),
        optionCount: 2,
      },
    },
    { now: FIXED_NOW },
  );
  return generateTerraform(p.options[0]!, p.requirements);
}

const tf = (p: TerraformProject) =>
  p.files
    .filter((f) => f.path.endsWith('.tf'))
    .map((f) => f.content)
    .join('\n');

/** Removes string literals except their ${...} interpolations, so references inside text are ignored. */
function code(hcl: string): string {
  return hcl.replace(/"(?:[^"\\]|\\.)*"/g, (s) => (s.match(/\$\{[^}]*\}/g) ?? []).join(' ')).replace(/^\s*#.*$/gm, '');
}

describe('str', () => {
  it('escapes quotes, backslashes and newlines', () => {
    expect(str('say "hi"\\now\n')).toBe('"say \\"hi\\"\\\\now\\n"');
  });

  it('neutralises template interpolation and directives (regression)', () => {
    // A JS replacement string would turn "$${" back into "${"; the escape must survive.
    expect(str('${file("/etc/passwd")}')).toBe('"$${file(\\"/etc/passwd\\")}"');
    expect(str('%{ if true }x%{ endif }')).toBe('"%%{ if true }x%%{ endif }"');
  });
});

describe('formatHcl', () => {
  it('reproduces terraform fmt output', () => {
    expect(formatHcl(fixture('fmt-input.tf'))).toBe(fixture('fmt-expected.tf'));
  });

  it('is idempotent', () => {
    const once = formatHcl(fixture('fmt-input.tf'));
    expect(formatHcl(once)).toBe(once);
  });
});

describe('generateTerraform', () => {
  const combos = PROVIDER_IDS.flatMap((provider) =>
    PATTERN_IDS.flatMap((pattern) => Object.keys(FEATURE_SETS).map((features) => [provider, pattern, features] as const)),
  );

  it.each(combos)('%s / %s / %s is internally consistent', (provider, pattern, features) => {
    const p = project(provider, pattern, FEATURE_SETS[features]);
    const all = tf(p);
    const paths = p.files.map((f) => f.path);
    for (const required of ['README.md', 'versions.tf', 'providers.tf', 'variables.tf', 'main.tf', 'outputs.tf', 'terraform.tfvars.example']) {
      expect(paths, required).toContain(required);
    }
    expect(p.resourceCount).toBeGreaterThanOrEqual(8);
    for (const f of p.files) {
      expect(f.content, f.path).not.toMatch(/undefined|NaN|\[object Object\]/);
      if (f.path.endsWith('.tf')) {
        expect(formatHcl(f.content), `${f.path} is fmt-stable`).toBe(f.content);
        const opens = (code(f.content).match(/[{[(]/g) ?? []).length;
        const closes = (code(f.content).match(/[}\])]/g) ?? []).length;
        expect(opens, `${f.path} brackets balance`).toBe(closes);
      }
    }

    const body = code(all);
    // Every var.* is declared.
    const declaredVars = new Set([...all.matchAll(/^variable "([\w-]+)"/gm)].map((m) => m[1]));
    for (const [, name] of body.matchAll(/\bvar\.([a-z_][a-z0-9_]*)/g)) expect(declaredVars.has(name), `var.${name}`).toBe(true);
    // Every local.* is defined in a locals block.
    const declaredLocals = new Set(
      [...all.matchAll(/^locals \{\n([\s\S]*?)^\}/gm)].flatMap((m) => [...m[1]!.matchAll(/^ {2}([a-z_][a-z0-9_]*)\s*=/gm)].map((x) => x[1])),
    );
    for (const [, name] of body.matchAll(/\blocal\.([a-z_][a-z0-9_]*)/g)) expect(declaredLocals.has(name), `local.${name}`).toBe(true);
    // Every data/resource reference points at a declared block.
    const declaredData = new Set([...all.matchAll(/^data "(\w+)" "([\w-]+)"/gm)].map((m) => `${m[1]}.${m[2]}`));
    const declaredResources = new Set([...all.matchAll(/^resource "(\w+)" "([\w-]+)"/gm)].map((m) => `${m[1]}.${m[2]}`));
    const withoutData = body.replace(/\bdata\.([a-z]+_[a-z0-9_]+)\.([\w-]+)/g, (_, t: string, n: string) => {
      expect(declaredData.has(`${t}.${n}`), `data.${t}.${n}`).toBe(true);
      return '';
    });
    for (const [, t, n] of withoutData.matchAll(/\b((?:aws|google|azurerm|oci|digitalocean|random)_[a-z0-9_]+)\.([a-z_][\w-]*)/g)) {
      expect(declaredResources.has(`${t}.${n}`), `${t}.${n}`).toBe(true);
    }
  });

  it('pins provider major versions', () => {
    expect(tf(project('aws', 'vm'))).toContain('version = "~> 6.0"');
    expect(tf(project('gcp', 'vm'))).toContain('version = "~> 8.0"');
    expect(tf(project('azure', 'vm'))).toContain('version = "~> 5.0"');
    expect(tf(project('oci', 'vm'))).toContain('version = "~> 9.0"');
    expect(tf(project('digitalocean', 'vm'))).toContain('version = "~> 2.0"');
  });

  it('carries the proposal sizing into variable defaults', () => {
    const p = project('aws', 'vm', { scale: { peakRps: 2000, availabilityTarget: 99.95 }, data: { databaseGb: 500 } });
    const vars = p.files.find((f) => f.path === 'variables.tf')!.content;
    expect(vars).toMatch(/default\s+= "db\.m7g\.2xlarge"/);
    expect(vars).toMatch(/variable "db_multi_az"[\s\S]*?default\s+= true/);
    expect(vars).toMatch(/variable "db_allocated_storage"[\s\S]*?default\s+= 500/);
  });

  it('adds regulated controls only when a regulated framework is in scope', () => {
    const plain = tf(project('aws', 'container_paas'));
    const regulated = tf(project('aws', 'container_paas', { compliance: { frameworks: ['pci_dss'] } }));
    expect(plain).not.toContain('resource "aws_kms_key" "main"');
    expect(regulated).toContain('resource "aws_kms_key" "main"');
    expect(regulated).toContain('resource "aws_flow_log" "main"');
    expect(regulated).toContain('resource "aws_wafv2_web_acl" "main"');
  });

  it('includes disaster recovery when the proposal does', () => {
    for (const provider of PROVIDER_IDS) {
      const p = project(provider, 'vm', { scale: { availabilityTarget: 99.99 } });
      if (provider === 'oci') expect(tf(p), provider).toContain('copy_policy');
      else expect(p.files.some((f) => f.path === 'dr.tf'), provider).toBe(true);
    }
  });

  it('keeps user-supplied text inert', () => {
    const p = project('azure', 'serverless', {
      project: { name: 'Evil ${file("/etc/passwd")}', client: 'Client %{ if true }x%{ endif }' },
      consultant: { company: 'Acme ${local.name}' },
    });
    // HCL is where ${...} would execute; the README is Markdown, where it is just text.
    const all = p.files.filter((f) => /\.tf$|\.tfvars/.test(f.path)).map((f) => f.content).join('\n');
    expect(all).toContain('Evil $${file(');
    expect(all).not.toMatch(/[^$]\$\{file\(/);
    // The generated code itself uses ${local.name}; the injected copy must be escaped.
    expect(all).toContain('"Acme $${local.name}"');
    expect(all).not.toContain('"Acme ${local.name}"');
    expect(all).not.toMatch(/[^%]%\{ if/);
  });

  it('documents required inputs and the component mapping in the README', () => {
    const readme = project('azure', 'vm').files.find((f) => f.path === 'README.md')!.content;
    expect(readme).toContain('## Architecture → Terraform');
    expect(readme).toContain('`admin_ssh_public_key`');
    expect(readme).toContain('terraform plan');
  });

  it.each(EXAMPLE_NAMES)('generates one project per option for %s', (name) => {
    const p = generateProposal(example(name), { now: FIXED_NOW });
    const projects = generateTerraformForProposal(p);
    expect(projects.map((x) => x.name)).toEqual(p.options.map((o) => expect.stringMatching(new RegExp(`^option-${o.letter.toLowerCase()}-`))));
    expect(new Set(projects.map((x) => x.name)).size).toBe(projects.length);
  });
});

describe('highlight', () => {
  it('escapes everything it renders', () => {
    const html = highlight('main.tf', 'description = "<img src=x onerror=alert(1)> ${var.a}"\n# <b>').join('\n');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<b>');
    expect(html).toContain('&lt;img');
    expect(html).toContain('tk-interp');
  });

  it('marks block keywords, attributes and references', () => {
    const [line1, line2] = highlight('main.tf', 'resource "aws_vpc" "main" {\n  vpc_id = aws_vpc.main.id\n');
    expect(line1).toContain('<span class="tk-kw">resource</span>');
    expect(line2).toContain('<span class="tk-attr">vpc_id</span>');
    expect(line2).toContain('<span class="tk-ref">aws_vpc.main.id</span>');
  });
});
