import { mkdir, readFile, writeFile, access } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import {
  COMPLIANCE_FRAMEWORKS,
  COMPLIANCE_LABELS,
  DEFAULT_REQUIREMENTS,
  PRICING_AS_OF,
  PROVIDERS,
  PROVIDER_IDS,
  generateProposal,
  usd,
} from '../core/index';
import { buildDiagram, renderDiagramSvg, renderDrawio } from '../diagram/index';
import { generateTerraformForProposal } from '../iac/index';
import { renderHtml, renderJson, renderMarkdown } from '../document/index';

const FORMATS = ['html', 'md', 'json', 'svg', 'drawio', 'terraform'] as const;
type Format = (typeof FORMATS)[number];

const HELP = `multicloud-architect — vendor-neutral cloud architecture proposals

Usage:
  mca generate <requirements.json> [--out <dir>] [--format html,md,json]
  mca init [file]            Write a starter requirements file (default: requirements.json)
  mca providers              Show the provider catalogue and compliance coverage
  mca help

Options:
  -o, --out <dir>       Output directory (default: ./out)
  -f, --format <list>   Comma-separated output formats (default: html,md):
                          html    print-ready proposal (Print → Save as PDF)
                          md      Markdown with Mermaid diagrams
                          json    full proposal data
                          svg     one architecture diagram per option
                          drawio  editable diagrams for draw.io, one page per option
                          terraform  a Terraform project per option (<name>-terraform/)
      --force           Overwrite an existing file with 'init'
`;

async function main(argv: string[]): Promise<number> {
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      out: { type: 'string', short: 'o', default: 'out' },
      format: { type: 'string', short: 'f', default: 'html,md' },
      force: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  const [command, ...rest] = positionals;

  if (values.help || !command || command === 'help') {
    process.stdout.write(HELP);
    return command || values.help ? 0 : 1;
  }

  switch (command) {
    case 'generate':
      return generate(rest[0], values.out!, values.format!);
    case 'init':
      return init(rest[0] ?? 'requirements.json', values.force!);
    case 'providers':
      return providers();
    default:
      process.stderr.write(`Unknown command "${command}".\n\n${HELP}`);
      return 1;
  }
}

async function generate(file: string | undefined, outDir: string, formatList: string): Promise<number> {
  if (!file) {
    process.stderr.write('Missing requirements file. Usage: mca generate <requirements.json>\n');
    return 1;
  }
  const formats = formatList.split(',').map((f) => f.trim().toLowerCase()).filter(Boolean);
  const unknown = formats.filter((f) => !(FORMATS as readonly string[]).includes(f));
  if (unknown.length) {
    process.stderr.write(`Unknown format(s): ${unknown.join(', ')}. Choose from ${FORMATS.join(', ')}.\n`);
    return 1;
  }

  let input: unknown;
  try {
    input = JSON.parse(await readFile(resolve(file), 'utf8'));
  } catch (err) {
    process.stderr.write(`Could not read ${file}: ${(err as Error).message}\n`);
    return 1;
  }

  let proposal;
  try {
    proposal = generateProposal(input);
  } catch (err) {
    process.stderr.write(`${(err as Error).message}\n`);
    return 1;
  }

  const r = proposal.requirements;
  process.stdout.write(`\n${r.project.name} — ${r.project.client}\n`);
  process.stdout.write(`Evaluated ${proposal.evaluated.length} designs; budget ${usd(r.budget.monthlyUsd)}/month\n\n`);
  for (const o of proposal.options) {
    process.stdout.write(
      `  ${o.letter}  ${o.title.padEnd(36)} ${usd(o.cost.monthly).padStart(9)}/mo  fit ${String(o.scores.overall).padStart(3)}  ${o.roleTitle}\n`,
    );
  }
  for (const w of proposal.warnings) process.stdout.write(`\n  ! ${w}`);
  if (proposal.warnings.length) process.stdout.write('\n');

  await mkdir(outDir, { recursive: true });
  const base = slug(`${r.project.client}-${r.project.name}`);
  const diagrams = proposal.options.map((o) => buildDiagram(o, r));
  const renderers: Record<Format, () => { suffix: string; content: string }[]> = {
    html: () => [{ suffix: '.html', content: renderHtml(proposal) }],
    md: () => [{ suffix: '.md', content: renderMarkdown(proposal) }],
    json: () => [{ suffix: '.json', content: renderJson(proposal) }],
    svg: () =>
      diagrams.map((d) => ({
        suffix: `-option-${d.letter.toLowerCase()}.svg`,
        content: renderDiagramSvg(d, { title: true, legend: true }),
      })),
    drawio: () => [{ suffix: '.drawio', content: renderDrawio(diagrams, { modified: proposal.generatedAt }) }],
    terraform: () =>
      generateTerraformForProposal(proposal).flatMap((project) =>
        project.files.map((file) => ({ suffix: `-terraform/${project.name}/${file.path}`, content: file.content })),
      ),
  };
  process.stdout.write('\n');
  for (const f of formats as Format[]) {
    const written = new Set<string>();
    for (const file of renderers[f]()) {
      const path = join(outDir, `${base}${file.suffix}`);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, file.content, 'utf8');
      // Terraform projects contain many files: report each project folder once.
      const shown = f === 'terraform' ? join(outDir, file.suffix.split('/').slice(0, 2).join('/').replace(/^-/, `${base}-`)) + '/' : path;
      if (!written.has(shown)) process.stdout.write(`  wrote ${shown}\n`);
      written.add(shown);
    }
  }
  if (formats.includes('html')) process.stdout.write('\n  Tip: open the HTML in a browser and use Print → Save as PDF for a client-ready PDF.\n');
  if (formats.includes('drawio')) process.stdout.write('  Tip: open the .drawio file at app.diagrams.net or in draw.io Desktop to keep editing.\n');
  if (formats.includes('terraform')) process.stdout.write('  Tip: each option folder is a standalone Terraform project — start with its README.md.\n');
  return proposal.options.length > 0 ? 0 : 2;
}

async function init(file: string, force: boolean): Promise<number> {
  const exists = await access(file).then(
    () => true,
    () => false,
  );
  if (exists && !force) {
    process.stderr.write(`${file} already exists. Use --force to overwrite.\n`);
    return 1;
  }
  await writeFile(file, `${JSON.stringify(DEFAULT_REQUIREMENTS, null, 2)}\n`, 'utf8');
  process.stdout.write(`Wrote ${file}. Edit it, then run: mca generate ${file}\n`);
  return 0;
}

function providers(): number {
  process.stdout.write(`Provider catalogue (pricing data ${PRICING_AS_OF})\n\n`);
  const header = ['Provider'.padEnd(30), ...COMPLIANCE_FRAMEWORKS.map((f) => COMPLIANCE_LABELS[f].padEnd(10))].join('');
  process.stdout.write(`${header}\n${'-'.repeat(header.length)}\n`);
  const mark = { full: 'yes', limited: 'limited', none: '—' } as const;
  for (const id of PROVIDER_IDS) {
    const p = PROVIDERS[id];
    process.stdout.write(
      [p.name.padEnd(30), ...COMPLIANCE_FRAMEWORKS.map((f) => mark[p.compliance[f].status].padEnd(10))].join('') + '\n',
    );
  }
  return 0;
}

function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80) || 'proposal';
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (err: unknown) => {
    process.stderr.write(`Unexpected error: ${(err as Error).stack ?? String(err)}\n`);
    process.exit(1);
  },
);
