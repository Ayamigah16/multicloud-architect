import { describe, expect, it } from 'vitest';
import { generateProposal, type ArchitectureOption } from '../src/core/engine';
import { PATTERN_IDS, PROVIDER_IDS, type PatternId, type ProviderId } from '../src/core/types';
import { renderDrawio } from '../src/diagram/drawio';
import { GLYPHS, ICON_CATEGORY, type IconKind } from '../src/diagram/icons';
import {
  applyOverrides,
  buildDiagram,
  edgeEnds,
  groupBounds,
  hasOverrides,
  nodeRect,
  orthogonalPoints,
  type Diagram,
  type Rect,
} from '../src/diagram/model';
import { renderDiagramSvg } from '../src/diagram/svg';
import { EXAMPLE_NAMES, FIXED_NOW, example } from './helpers';

const gen = (input: unknown) => generateProposal(input, { now: FIXED_NOW });

/** Forces a single provider × pattern design so every combination can be laid out and checked. */
function only(provider: ProviderId, pattern: PatternId, extra: Record<string, unknown> = {}): { option: ArchitectureOption; diagram: Diagram } {
  const p = gen({
    ...extra,
    preferences: {
      excludedProviders: PROVIDER_IDS.filter((id) => id !== provider),
      excludedPatterns: PATTERN_IDS.filter((id) => id !== pattern),
      optionCount: 2,
    },
  });
  const option = p.options[0]!;
  return { option, diagram: buildDiagram(option, p.requirements) };
}

const FEATURE_SETS: Record<string, Record<string, unknown>> = {
  minimal: { features: { cdn: false, cache: false, asyncProcessing: false } },
  full: { features: { cdn: true, cache: true, asyncProcessing: true }, compliance: { waf: true } },
  regulated_dr: {
    features: { cdn: true, cache: true, asyncProcessing: true },
    compliance: { frameworks: ['hipaa', 'soc2'] },
    scale: { availabilityTarget: 99.99 },
  },
};

const overlaps = (a: Rect, b: Rect, inset = 0) =>
  a.x + inset < b.x + b.w - inset && b.x + inset < a.x + a.w - inset && a.y + inset < b.y + b.h - inset && b.y + inset < a.y + a.h - inset;

/** Does an axis-aligned segment cross the interior of a rectangle? */
function segmentHits([x1, y1]: [number, number], [x2, y2]: [number, number], r: Rect): boolean {
  if (x1 === x2) {
    const [lo, hi] = [Math.min(y1, y2), Math.max(y1, y2)];
    return x1 > r.x && x1 < r.x + r.w && hi > r.y && lo < r.y + r.h;
  }
  const [lo, hi] = [Math.min(x1, x2), Math.max(x1, x2)];
  return y1 > r.y && y1 < r.y + r.h && hi > r.x && lo < r.x + r.w;
}

const ancestors = (d: Diagram, groupId?: string): Set<string> => {
  const out = new Set<string>();
  let g = d.groups.find((x) => x.id === groupId);
  while (g) {
    out.add(g.id);
    g = d.groups.find((x) => x.id === g!.parent);
  }
  return out;
};

describe('auto-layout invariants for every provider × pattern × feature set', () => {
  const combos = PROVIDER_IDS.flatMap((provider) =>
    PATTERN_IDS.flatMap((pattern) => Object.keys(FEATURE_SETS).map((features) => [provider, pattern, features] as const)),
  );

  it.each(combos)('%s / %s / %s', (provider, pattern, features) => {
    const { diagram: d } = only(provider, pattern, FEATURE_SETS[features]);
    const bounds = groupBounds(d);
    const rects = d.nodes.map((n) => ({ n, r: nodeRect(n) }));

    // 1. No two components overlap.
    for (let i = 0; i < rects.length; i++) {
      for (let j = i + 1; j < rects.length; j++) {
        expect(overlaps(rects[i]!.r, rects[j]!.r), `${rects[i]!.n.id} overlaps ${rects[j]!.n.id}`).toBe(false);
      }
    }
    // 2. Components never sit inside a container they don't belong to.
    for (const { n, r } of rects) {
      const mine = ancestors(d, n.group);
      for (const [gid, gr] of bounds) {
        if (!mine.has(gid)) expect(overlaps(r, gr), `${n.id} intrudes into ${gid}`).toBe(false);
      }
    }
    // 3. Sibling containers don't collide.
    for (const a of d.groups) {
      for (const b of d.groups) {
        if (a.id >= b.id || a.parent !== b.parent) continue;
        const ra = bounds.get(a.id);
        const rb = bounds.get(b.id);
        if (ra && rb) expect(overlaps(ra, rb), `${a.id} collides with ${b.id}`).toBe(false);
      }
    }
    // 4. Generated connections never pass through a component other than their own ends.
    const byId = new Map(d.nodes.map((n) => [n.id, n]));
    for (const e of d.edges) {
      const a = byId.get(e.source)!;
      const b = byId.get(e.target)!;
      expect(a && b, `edge ${e.id} references missing nodes`).toBeTruthy();
      const pts = orthogonalPoints(edgeEnds(a, b));
      for (const { n, r } of rects) {
        if (n.id === e.source || n.id === e.target) continue;
        for (let k = 0; k < pts.length - 1; k++) {
          expect(segmentHits(pts[k]!, pts[k + 1]!, r), `edge ${e.id} crosses ${n.id}`).toBe(false);
        }
      }
    }
  });
});

describe('buildDiagram', () => {
  it('places every architecture component on the diagram', () => {
    const { option, diagram } = only('aws', 'kubernetes', FEATURE_SETS.regulated_dr);
    const kinds = new Set(diagram.nodes.map((n) => n.componentKind));
    for (const c of option.components) expect(kinds.has(c.kind), c.kind).toBe(true);
    expect(diagram.nodes.some((n) => n.id === 'dr_database')).toBe(true);
  });

  it('attaches cost lines to components and keeps the rest as unplaced costs', () => {
    const { option, diagram } = only('aws', 'vm', FEATURE_SETS.full);
    const placed = diagram.nodes.flatMap((n) => n.costs).reduce((s, c) => s + c.monthly, 0);
    const unplaced = diagram.unplacedCosts.reduce((s, c) => s + c.monthly, 0);
    expect(placed + unplaced).toBeCloseTo(option.cost.monthly, 0);
    expect(diagram.unplacedCosts.map((c) => c.service)).toContain('Internet data transfer');
  });

  it('puts third-party services outside the provider cloud', () => {
    const { diagram } = only('digitalocean', 'container_paas', FEATURE_SETS.full);
    const tp = diagram.nodes.filter((n) => n.thirdParty);
    expect(tp.length).toBeGreaterThan(0);
    for (const n of tp) expect(ancestors(diagram, n.group).has('cloud'), n.id).toBe(false);
  });

  it('keeps managed compute outside the VPC but VM and Kubernetes workloads inside it', () => {
    expect(only('gcp', 'container_paas').diagram.nodes.find((n) => n.id === 'compute')!.group).toBe('region');
    expect(only('aws', 'container_paas').diagram.nodes.find((n) => n.id === 'compute')!.group).toBe('network');
    expect(only('azure', 'kubernetes').diagram.nodes.find((n) => n.id === 'compute')!.group).toBe('network');
    expect(only('oci', 'serverless').diagram.nodes.find((n) => n.id === 'compute')!.group).toBe('region');
  });

  it('labels the region with the data-residency requirement', () => {
    const { diagram } = only('azure', 'vm', { compliance: { dataResidency: 'eu' } });
    expect(diagram.groups.find((g) => g.id === 'region')!.label).toBe('Primary region · European Union');
  });

  it('is deterministic', () => {
    const p = gen(example('eu-fintech'));
    expect(JSON.stringify(buildDiagram(p.options[0]!, p.requirements))).toBe(JSON.stringify(buildDiagram(p.options[0]!, p.requirements)));
  });
});

describe('applyOverrides', () => {
  const { diagram: base } = only('aws', 'container_paas', FEATURE_SETS.full);

  it('applies positions and labels', () => {
    const d = applyOverrides(base, { positions: { database: { x: 999, y: 555 } }, labels: { database: 'Primary DB' } });
    const db = d.nodes.find((n) => n.id === 'database')!;
    expect([db.x, db.y, db.label]).toEqual([999, 555, 'Primary DB']);
    expect(db.service).toContain('Amazon RDS');
  });

  it('ignores blank renames', () => {
    const d = applyOverrides(base, { labels: { database: '   ' } });
    expect(d.nodes.find((n) => n.id === 'database')!.label).toBe(base.nodes.find((n) => n.id === 'database')!.label);
  });

  it('hides nodes along with their edges and empty containers', () => {
    const d = applyOverrides(base, { hidden: ['cache', 'cdn', 'waf'] });
    expect(d.nodes.some((n) => n.id === 'cache')).toBe(false);
    expect(d.edges.some((e) => e.source === 'cache' || e.target === 'cache')).toBe(false);
    // CDN and WAF are pass-through, so hiding them reconnects Users → ingress, keeping the label.
    const bridged = d.edges.find((e) => e.source === 'users')!;
    expect([bridged.target, bridged.label]).toEqual(['ingress', 'HTTPS']);
  });

  it('does not bridge through hidden hub components', () => {
    const d = applyOverrides(base, { hidden: ['compute'] });
    expect(d.edges.some((e) => e.source === 'ingress')).toBe(false);
  });

  it('adds notes and user connections, and removes generated connections', () => {
    const d = applyOverrides(base, {
      notes: [{ id: 'note-1', text: 'Phase 2', x: 0, y: 600 }],
      edges: [{ id: 'user:queue->logging', source: 'queue', target: 'logging', label: 'Metrics' }],
      removedEdges: ['compute->cache'],
      labels: { 'edge:compute->database': 'Postgres wire protocol' },
    });
    expect(d.nodes.find((n) => n.id === 'note-1')?.type).toBe('note');
    expect(d.edges.find((e) => e.id === 'user:queue->logging')?.userAdded).toBe(true);
    expect(d.edges.some((e) => e.id === 'compute->cache')).toBe(false);
    expect(d.edges.find((e) => e.id === 'compute->database')!.label).toBe('Postgres wire protocol');
  });

  it('drops user connections whose endpoints are hidden', () => {
    const d = applyOverrides(base, { edges: [{ id: 'u1', source: 'queue', target: 'cache' }], hidden: ['cache'] });
    expect(d.edges.some((e) => e.id === 'u1')).toBe(false);
  });

  it('reports whether a diagram has edits', () => {
    expect(hasOverrides(undefined)).toBe(false);
    expect(hasOverrides({ positions: {}, hidden: [] })).toBe(false);
    expect(hasOverrides({ hidden: ['cache'] })).toBe(true);
  });
});

describe('renderDiagramSvg', () => {
  it.each(EXAMPLE_NAMES)('renders every option of %s', (name) => {
    const p = gen(example(name));
    for (const o of p.options) {
      const svg = renderDiagramSvg(buildDiagram(o, p.requirements), { title: true, legend: true });
      expect(svg.startsWith('<svg')).toBe(true);
      expect(svg).not.toMatch(/undefined|NaN/);
      // Icons are inlined as groups, so the document holds exactly one <svg> root.
      expect(svg.match(/<svg/g)).toHaveLength(1);
    }
  });

  it('escapes user-edited text', () => {
    const { diagram } = only('aws', 'vm');
    const svg = renderDiagramSvg(
      applyOverrides(diagram, {
        labels: { database: '<script>alert(1)</script>' },
        notes: [{ id: 'n', text: '"quoted" & <b>bold</b>', x: 0, y: 700 }],
      }),
    );
    expect(svg).not.toContain('<script>');
    expect(svg).not.toContain('<b>');
    expect(svg).toContain('&lt;script&gt;');
    expect(svg).toContain('&quot;quoted&quot; &amp;');
  });
});

describe('renderDrawio', () => {
  const p = gen(example('healthcare-saas'));
  const diagrams = p.options.map((o) => buildDiagram(o, p.requirements));
  const xml = renderDrawio(diagrams, { modified: FIXED_NOW.toISOString() });

  it('writes one page per option with valid cell references', () => {
    expect(xml.match(/<diagram /g)).toHaveLength(diagrams.length);
    const ids = new Set([...xml.matchAll(/<mxCell id="([^"]+)"/g)].map((m) => m[1]));
    for (const m of xml.matchAll(/(source|target|parent)="([^"]+)"/g)) expect(ids.has(m[2]), m[0]).toBe(true);
  });

  it('never leaves a raw "<" inside an attribute value', () => {
    for (const m of xml.matchAll(/="([^"]*)"/g)) expect(m[1]!.includes('<'), m[1]!.slice(0, 80)).toBe(false);
  });

  it('uses only draw.io AWS icon names verified against the draw.io sidebar', () => {
    const verified = new Set([
      'lambda', 'fargate', 'eks', 'ec2', 'api_gateway', 'cloudfront', 'rds', 'elasticache', 's3', 'sqs', 'waf',
      'secrets_manager', 'guardduty', 'single_sign_on', 'cloudwatch_2', 'application_load_balancer', 'nat_gateway',
      'users', 'group_aws_cloud_alt', 'group_region', 'group_vpc2', 'resourceIcon', 'group',
    ]);
    const used = [...xml.matchAll(/mxgraph\.aws4\.([A-Za-z0-9_]+)/g)].map((m) => m[1]!);
    expect(used.length).toBeGreaterThan(10);
    for (const name of used) expect(verified.has(name), name).toBe(true);
  });

  it('uses official Azure icons on Azure pages and embedded icons elsewhere', () => {
    const azure = gen(example('eu-fintech'));
    const azureXml = renderDrawio([buildDiagram(azure.options[0]!, azure.requirements)]);
    expect(azure.options[0]!.provider.id).toBe('azure');
    expect(azureXml).toContain('img/lib/azure2/compute/Kubernetes_Services.svg');
    const oci = only('oci', 'vm').diagram;
    const ociXml = renderDrawio([oci]);
    expect(ociXml).not.toContain('mxgraph.aws4');
    expect(ociXml).toContain('image=data:image/svg+xml,');
  });

  it('carries canvas edits into the export', () => {
    const edited = applyOverrides(diagrams[0]!, { labels: { database: 'Patient DB' }, notes: [{ id: 'n1', text: 'Phase 2', x: 0, y: 800 }] });
    const out = renderDrawio([edited]);
    expect(out).toContain('Patient DB');
    expect(out).toContain('Phase 2');
  });
});

describe('icon set', () => {
  it('has a glyph and category for every icon kind', () => {
    for (const kind of Object.keys(ICON_CATEGORY) as IconKind[]) expect(GLYPHS[kind], kind).toBeTruthy();
    expect(Object.keys(GLYPHS).sort()).toEqual(Object.keys(ICON_CATEGORY).sort());
  });
});
