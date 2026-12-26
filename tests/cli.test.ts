import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('..', import.meta.url));
const tsx = join(root, 'node_modules', '.bin', 'tsx');
const cli = join(root, 'src', 'cli', 'index.ts');
const work = mkdtempSync(join(tmpdir(), 'mca-cli-'));

afterAll(() => rmSync(work, { recursive: true, force: true }));

const run = (...args: string[]) => spawnSync(tsx, [cli, ...args], { cwd: work, encoding: 'utf8' });

describe('cli', () => {
  it('generates html, markdown and json files', () => {
    const out = join(work, 'out');
    const res = run('generate', join(root, 'examples', 'healthcare-saas.json'), '-o', out, '-f', 'html,md,json');
    expect(res.status, res.stderr).toBe(0);
    expect(res.stdout).toContain('Best overall fit');
    for (const ext of ['html', 'md', 'json']) {
      expect(existsSync(join(out, `northwind-health-patient-portal-platform.${ext}`))).toBe(true);
    }
  }, 30_000);

  it('exports per-option SVG diagrams and a multi-page draw.io file', () => {
    const out = join(work, 'diagrams');
    const res = run('generate', join(root, 'examples', 'eu-fintech.json'), '-o', out, '-f', 'svg,drawio');
    expect(res.status, res.stderr).toBe(0);
    const base = join(out, 'brightwater-payments-gmbh-payments-api-modernisation');
    for (const letter of ['a', 'b', 'c']) {
      expect(readFileSync(`${base}-option-${letter}.svg`, 'utf8').startsWith('<svg')).toBe(true);
    }
    const drawio = readFileSync(`${base}.drawio`, 'utf8');
    expect(drawio.match(/<diagram /g)).toHaveLength(3);
    expect(drawio).toContain('img/lib/azure2/');
  }, 30_000);

  it('exports a Terraform project per option', () => {
    const out = join(work, 'iac');
    const res = run('generate', join(root, 'examples', 'startup-mvp.json'), '-o', out, '-f', 'terraform');
    expect(res.status, res.stderr).toBe(0);
    const base = join(out, 'fernleaf-labs-marketplace-mvp-launch-terraform');
    const dirs = readdirSync(base).sort();
    expect(dirs).toHaveLength(3);
    for (const dir of dirs) {
      expect(dir).toMatch(/^option-[abc]-/);
      for (const file of ['README.md', 'versions.tf', 'variables.tf', 'outputs.tf']) {
        expect(existsSync(join(base, dir, file)), `${dir}/${file}`).toBe(true);
      }
    }
    expect(res.stdout.match(/wrote .*-terraform\/option-/g)).toHaveLength(3);
  }, 30_000);

  it('writes a starter file with init and refuses to overwrite it', () => {
    const file = join(work, 'requirements.json');
    expect(run('init', file).status).toBe(0);
    expect(JSON.parse(readFileSync(file, 'utf8')).project.client).toBe('Acme Corp');
    const again = run('init', file);
    expect(again.status).toBe(1);
    expect(again.stderr).toContain('already exists');
  }, 30_000);

  it('reports validation errors with a non-zero exit code', () => {
    const bad = join(work, 'bad.json');
    execFileSync('node', ['-e', `require('fs').writeFileSync(${JSON.stringify(bad)}, JSON.stringify({ budget: { monthlyUsd: -5 } }))`]);
    const res = run('generate', bad);
    expect(res.status).toBe(1);
    expect(res.stderr).toContain('budget.monthlyUsd');
  }, 30_000);

  it('rejects unknown formats', () => {
    const res = run('generate', join(root, 'examples', 'startup-mvp.json'), '-f', 'pdf');
    expect(res.status).toBe(1);
    expect(res.stderr).toContain('Unknown format');
  }, 30_000);
});
