/**
 * Framework-independent architecture diagram model with a deterministic auto-layout.
 *
 * One model feeds three renderers: the interactive canvas (React Flow), the static SVG used in
 * proposals and image exports, and the draw.io exporter. Users can adjust a diagram on the canvas;
 * those edits are stored as `DiagramOverrides` and re-applied on top of the generated layout, so
 * they survive requirement changes that regenerate the option.
 */
import type { ArchitectureComponent, ArchitectureOption, ComponentKind } from '../core/engine';
import { num } from '../core/format';
import type { Requirements } from '../core/requirements';
import type { ComponentId, PatternId, ProviderId } from '../core/types';
import { GEOGRAPHY_LABELS } from '../core/types';
import { PROVIDERS } from '../core/catalog/providers';
import type { IconKind } from './icons';

export const NODE_W = 132;
export const NODE_H = 104;
export const TILE = 48;
export const TILE_TOP = 4;
/** Padding between a group's border and its contents. */
export const GROUP_PAD = 18;
/** Height reserved for a group's title above its contents. */
export const GROUP_LABEL_H = 24;
const COL_GAP = 52;
const ROW_H = NODE_H + 26;
const BAND_GAP = 36;

export type GroupKind = 'cloud' | 'region' | 'network' | 'shared' | 'third_party' | 'dr';

export interface DiagramGroup {
  id: string;
  kind: GroupKind;
  label: string;
  parent?: string;
  stroke: string;
  dashed: boolean;
}

export interface NodeCost {
  service: string;
  detail: string;
  monthly: number;
}

export interface DiagramNode {
  id: string;
  type: 'service' | 'note';
  icon?: IconKind;
  label: string;
  sublabel?: string;
  /** Full provider service name (labels may be shortened or renamed by the user). */
  service?: string;
  purpose?: string;
  layer?: ArchitectureComponent['layer'];
  componentKind?: ComponentKind | 'users';
  group?: string;
  x: number;
  y: number;
  thirdParty: boolean;
  costs: NodeCost[];
  /** Free text for notes. */
  text?: string;
}

export interface DiagramEdge {
  id: string;
  source: string;
  target: string;
  label?: string;
  dashed?: boolean;
  userAdded?: boolean;
}

export interface Diagram {
  /** Stable key for persisting user edits: `${provider}:${pattern}`. */
  key: string;
  title: string;
  letter: string;
  provider: { id: ProviderId; name: string; shortName: string; color: string };
  pattern: PatternId;
  nodes: DiagramNode[];
  groups: DiagramGroup[];
  edges: DiagramEdge[];
  /** Costs that do not belong to a single box (data transfer, support, region premiums). */
  unplacedCosts: NodeCost[];
  totalMonthly: number;
}

export interface DiagramOverrides {
  positions?: Record<string, { x: number; y: number }>;
  labels?: Record<string, string>;
  hidden?: string[];
  notes?: { id: string; text: string; x: number; y: number }[];
  edges?: DiagramEdge[];
  removedEdges?: string[];
}

export const diagramKey = (o: Pick<ArchitectureOption, 'provider' | 'pattern'>) => `${o.provider.id}:${o.pattern.id}`;

const NETWORK_LABEL: Record<ProviderId, string> = {
  aws: 'VPC',
  gcp: 'VPC network',
  azure: 'Virtual network (VNet)',
  oci: 'Virtual cloud network (VCN)',
  digitalocean: 'VPC network',
};

/** Cost line ids that belong to each diagram component. */
const COST_LINES: Partial<Record<ComponentKind, ComponentId[]>> = {
  cdn: ['cdn'],
  waf: ['waf'],
  ingress: ['ingress'],
  control_plane: ['control_plane'],
  compute: ['compute'],
  database: ['database', 'backup'],
  cache: ['cache'],
  object_storage: ['object_storage'],
  queue: ['queue'],
  secrets: ['secrets'],
  posture: ['posture'],
  nat: ['nat'],
  logging: ['logging'],
  dr: ['dr'],
};

/** Short label: drop parenthesised qualifiers ("Amazon EKS (managed node groups)" → "Amazon EKS"). */
export function shortLabel(service: string): string {
  return service.replace(/\s*\([^)]*\)/g, '').trim() || service;
}

function iconFor(kind: ComponentKind, pattern: PatternId): IconKind {
  switch (kind) {
    case 'ingress':
      return pattern === 'serverless' ? 'api_gateway' : 'load_balancer';
    case 'compute':
      return pattern === 'serverless'
        ? 'function'
        : pattern === 'container_paas'
          ? 'container'
          : pattern === 'kubernetes'
            ? 'kubernetes'
            : 'vm';
    default:
      return kind;
  }
}

function sublabelFor(kind: ComponentKind, o: ArchitectureOption): string | undefined {
  const s = o.sizing;
  const c = s.compute;
  switch (kind) {
    case 'cdn':
      return `${num(s.cdn.gb)} GB/mo at edge`;
    case 'waf':
      return 'Managed rule sets';
    case 'ingress':
      return o.pattern.id === 'serverless' ? `${num(s.requestsMillions)}M requests/mo` : 'TLS · L7 routing';
    case 'control_plane':
      return 'SLA-backed control plane';
    case 'compute':
      if (o.pattern.id === 'serverless') return `${num(s.requestsMillions)}M invocations/mo`;
      if (o.pattern.id === 'container_paas') return `~${num(c.avgVcpu)} vCPU average`;
      return `${c.nodes} × 2 vCPU (scales ${c.minNodes}–${c.maxNodes})`;
    case 'database':
      return `${s.db.label}${s.db.ha ? ' · HA' : ''}`;
    case 'cache':
      return `~${6 * s.cache.multiplier} GB${s.cache.ha ? ' · replica' : ''}`;
    case 'object_storage':
      return `${num(s.objectStorageGb)} GB`;
    case 'queue':
      return `${num(s.queue.millions)}M messages/mo`;
    case 'logging':
      return `~${num(s.logsGb)} GB/mo`;
    case 'nat':
      return 'Outbound only';
    default:
      return undefined;
  }
}

function costsFor(kind: ComponentKind, o: ArchitectureOption): NodeCost[] {
  const ids = COST_LINES[kind] ?? [];
  return o.cost.lines
    .filter((l) => ids.includes(l.id))
    .map((l) => ({ service: l.service, detail: l.detail, monthly: l.monthly }));
}

/**
 * True when the application tier runs inside the private network. VMs and Kubernetes nodes always
 * do; container platforms without built-in ingress (ECS on Fargate, OCI Container Instances) run
 * tasks in VPC subnets, whereas Cloud Run, Container Apps, App Platform and functions are managed
 * services outside it.
 */
function computeInNetwork(o: ArchitectureOption): boolean {
  if (o.pattern.id === 'vm' || o.pattern.id === 'kubernetes') return true;
  if (o.pattern.id === 'container_paas') return !PROVIDERS[o.provider.id].paasIngress.included;
  return false;
}

interface Slot {
  col: string;
  row: number;
}

/**
 * Builds the diagram for an architecture option with a layered, left-to-right auto-layout:
 * clients → edge → ingress → compute → data → regional services, nested inside cloud / region /
 * private-network containers, with shared security & operations services, third-party services
 * and any disaster-recovery region in bands below.
 */
export function buildDiagram(option: ArchitectureOption, req: Requirements): Diagram {
  const pattern = option.pattern.id;
  const byKind = new Map(option.components.map((c) => [c.kind, c]));
  const has = (k: ComponentKind) => byKind.has(k);
  const providerName = option.provider.name;
  const inNetwork = computeInNetwork(option);

  const geo = req.compliance.dataResidency;
  const groups: DiagramGroup[] = [
    { id: 'cloud', kind: 'cloud', label: providerName, stroke: option.provider.color, dashed: false },
    {
      id: 'region',
      kind: 'region',
      label: geo === 'any' ? 'Primary region' : `Primary region · ${GEOGRAPHY_LABELS[geo]}`,
      parent: 'cloud',
      stroke: '#00A4A6',
      dashed: true,
    },
    { id: 'network', kind: 'network', label: NETWORK_LABEL[option.provider.id], parent: 'region', stroke: '#8C4FFF', dashed: false },
    { id: 'shared', kind: 'shared', label: 'Security & operations', parent: 'cloud', stroke: '#7D8998', dashed: true },
    { id: 'tp-edge', kind: 'third_party', label: 'Third-party edge', stroke: '#9AA3B2', dashed: true },
    { id: 'tp-shared', kind: 'third_party', label: 'Third-party services', stroke: '#9AA3B2', dashed: true },
  ];
  if (has('dr')) {
    groups.push({ id: 'dr', kind: 'dr', label: 'Secondary region · warm standby', parent: 'cloud', stroke: '#147EBA', dashed: true });
  }
  const pathOf = (groupId?: string): string[] => {
    const path: string[] = [];
    let g = groups.find((x) => x.id === groupId);
    while (g) {
      path.unshift(g.id);
      g = groups.find((x) => x.id === g!.parent);
    }
    return path;
  };

  // ---- Assign components to groups and grid slots -----------------------------------------
  // Main flow runs left→right on row 0: clients → edge → ingress → compute → data → DR region.
  // Regional managed services (object storage, queue) sit on row −1 above the private network so
  // that every edge from the compute tier has its own lane and never crosses another node.
  const edgeComponents = option.components.filter((c) => c.layer === 'Edge');
  const tpEdge = edgeComponents.filter((c) => c.thirdParty);
  const nativeEdge = edgeComponents.filter((c) => !c.thirdParty);
  const appGroup = inNetwork ? 'network' : 'region';

  const columns: { id: string; group?: string }[] = [{ id: 'clients' }];
  if (tpEdge.length) columns.push({ id: 'tp-edge', group: 'tp-edge' });
  if (nativeEdge.length) columns.push({ id: 'edge', group: 'cloud' });
  columns.push({ id: 'ingress', group: appGroup }, { id: 'compute', group: appGroup }, { id: 'data', group: 'network' });
  if (has('dr')) columns.push({ id: 'dr', group: 'dr' });

  const placed: { component?: ArchitectureComponent; id: string; group?: string; slot: Slot }[] = [];
  const place = (id: string, component: ArchitectureComponent | undefined, group: string | undefined, slot: Slot) =>
    placed.push({ id, component, group, slot });

  tpEdge.forEach((c, i) => place(c.kind, c, 'tp-edge', { col: 'tp-edge', row: i }));
  nativeEdge.forEach((c, i) => place(c.kind, c, 'cloud', { col: 'edge', row: i }));
  place('ingress', byKind.get('ingress'), appGroup, { col: 'ingress', row: 0 });
  place('compute', byKind.get('compute'), appGroup, { col: 'compute', row: 0 });
  if (has('control_plane')) place('control_plane', byKind.get('control_plane'), appGroup, { col: 'compute', row: 1 });
  place('database', byKind.get('database'), 'network', { col: 'data', row: 0 });
  let dataRow = 1;
  if (has('cache')) place('cache', byKind.get('cache'), 'network', { col: 'data', row: dataRow++ });
  if (has('nat')) {
    if (inNetwork) {
      // Beside the workloads it serves: under compute, or under ingress when the control plane is there.
      place('nat', byKind.get('nat'), 'network', has('control_plane') ? { col: 'ingress', row: 1 } : { col: 'compute', row: 1 });
    } else {
      place('nat', byKind.get('nat'), 'network', { col: 'data', row: dataRow++ });
    }
  }
  place('object_storage', byKind.get('object_storage'), 'region', { col: 'data', row: -1 });
  if (has('queue')) place('queue', byKind.get('queue'), 'region', { col: 'compute', row: -1 });

  // ---- Column x positions: gaps grow with the number of container borders crossed ----------
  const colX = new Map<string, number>();
  let x = 0;
  let prevPath: string[] | null = null;
  for (const col of columns) {
    const path = pathOf(col.group);
    if (prevPath) {
      let common = 0;
      while (common < path.length && common < prevPath.length && path[common] === prevPath[common]) common++;
      const crossings = prevPath.length - common + (path.length - common);
      x += NODE_W + COL_GAP + crossings * GROUP_PAD;
    }
    colX.set(col.id, x);
    prevPath = path;
  }

  // Row −1 must clear the network container's border and title above row 0.
  const aboveY = -(NODE_H + GROUP_PAD + GROUP_LABEL_H + BAND_GAP);
  const rowY = (row: number) => (row < 0 ? aboveY : row * ROW_H);

  const nodes: DiagramNode[] = [];
  const pushNode = (id: string, c: ArchitectureComponent | undefined, group: string | undefined, nx: number, ny: number) => {
    if (!c) return;
    nodes.push({
      id,
      type: 'service',
      icon: iconFor(c.kind, pattern),
      label: shortLabel(c.service),
      sublabel: sublabelFor(c.kind, option),
      service: c.service,
      purpose: c.purpose,
      layer: c.layer,
      componentKind: c.kind,
      group,
      x: nx,
      y: ny,
      thirdParty: c.thirdParty,
      costs: costsFor(c.kind, option),
    });
  };

  nodes.push({
    id: 'users',
    type: 'service',
    icon: 'users',
    label: 'Users & client apps',
    sublabel: `${req.scale.monthlyActiveUsers.toLocaleString('en-US')} MAU`,
    purpose: `Peak ${num(req.scale.peakRps)} requests/second`,
    componentKind: 'users',
    x: colX.get('clients')!,
    y: 0,
    thirdParty: false,
    costs: [],
  });
  for (const p of placed) pushNode(p.id, p.component, p.group, colX.get(p.slot.col)!, rowY(p.slot.row));

  // Disaster-recovery region to the right of the data tier, so replication is a straight line.
  if (has('dr')) {
    const dr = byKind.get('dr')!;
    const database = byKind.get('database')!;
    nodes.push({
      id: 'dr_database',
      type: 'service',
      icon: 'database',
      label: 'Cross-region replica',
      sublabel: shortLabel(database.service),
      service: `Read replica of ${database.service}`,
      purpose: 'Promoted to primary during a regional failover',
      layer: 'Resilience',
      componentKind: 'dr',
      group: 'dr',
      x: colX.get('dr')!,
      y: 0,
      thirdParty: false,
      costs: [],
    });
    nodes.push({
      id: 'dr_compute',
      type: 'service',
      icon: iconFor('compute', pattern),
      label: 'Standby application tier',
      sublabel: '~50% of primary capacity',
      service: `${dr.service}: ${shortLabel(byKind.get('compute')!.service)}`,
      purpose: dr.purpose,
      layer: 'Resilience',
      componentKind: 'dr',
      group: 'dr',
      x: colX.get('dr')!,
      y: ROW_H,
      thirdParty: false,
      costs: costsFor('dr', option),
    });
  }

  // Column spacing accounts for container padding but not titles; a title wider than its content
  // widens the container and can push it into its right-hand neighbour. Shift neighbours clear.
  const separate = (leftGroup: string, rightGroup: string) => {
    const used = new Set(nodes.flatMap((n) => pathOf(n.group)));
    const live = groups.filter((g) => used.has(g.id));
    const b = groupBounds({ nodes, groups: live });
    const l = b.get(leftGroup);
    const r = b.get(rightGroup);
    if (!l || !r) return;
    const shift = l.x + l.w + COL_GAP / 2 - r.x;
    if (shift <= 0) return;
    for (const n of nodes) if (n.x >= r.x) n.x += shift;
  };
  separate('tp-edge', 'cloud');
  if (has('dr')) separate('region', 'dr');

  // Shared security & operations services in a band below, wrapped to the width of the cloud
  // content; third-party ones sit outside the provider cloud entirely.
  const mainBottom = Math.max(...nodes.map((n) => n.y + NODE_H));
  const shared = option.components.filter((c) => (c.layer === 'Security' || c.layer === 'Operations') && c.kind !== 'nat');
  const nativeShared = shared.filter((c) => !c.thirdParty);
  const tpShared = shared.filter((c) => c.thirdParty);
  const cloudCols = columns.filter((c) => c.group && c.group !== 'tp-edge').map((c) => colX.get(c.id)!);
  // One extra slot is allowed so a single item is never orphaned onto its own row.
  const perRow = (n: number) => (n <= cloudCols.length + 1 ? Math.max(1, n) : Math.max(3, cloudCols.length));
  const startX = cloudCols[0] ?? 0;
  const step = NODE_W + COL_GAP;
  const layoutBand = (items: ArchitectureComponent[], group: string, top: number) => {
    const n = perRow(items.length);
    items.forEach((c, i) => pushNode(c.kind, c, group, startX + (i % n) * step, top + Math.floor(i / n) * ROW_H));
    return top + (Math.ceil(items.length / n) - 1) * ROW_H + NODE_H;
  };
  let bottom = mainBottom;
  if (nativeShared.length) {
    // Leave room to exit the network and region containers and enter the shared one.
    bottom = layoutBand(nativeShared, 'shared', bottom + BAND_GAP + 3 * GROUP_PAD + GROUP_LABEL_H);
  }
  if (tpShared.length) {
    bottom = layoutBand(tpShared, 'tp-shared', bottom + BAND_GAP + 3 * GROUP_PAD + GROUP_LABEL_H);
  }

  const usedGroups = new Set<string>();
  for (const n of nodes) for (const g of pathOf(n.group)) usedGroups.add(g);

  // ---- Edges -------------------------------------------------------------------------------
  const ids = new Set(nodes.map((n) => n.id));
  const edges: DiagramEdge[] = [];
  const link = (source: string, target: string, label?: string, dashed = false) => {
    if (ids.has(source) && ids.has(target)) edges.push({ id: `${source}->${target}`, source, target, label, dashed });
  };
  const chain = ['users', ...tpEdge.map((c) => c.kind), ...nativeEdge.map((c) => c.kind), 'ingress'];
  chain.slice(1).forEach((target, i) => link(chain[i]!, target, i === 0 ? 'HTTPS' : undefined));
  link('ingress', 'compute', pattern === 'serverless' ? 'Invoke' : 'HTTP');
  link('control_plane', 'compute', 'Orchestrates', true);
  link('compute', 'database', 'SQL · TLS');
  link('compute', 'cache', 'Cache');
  link('compute', 'object_storage', 'Objects');
  link('compute', 'queue', 'Jobs');
  // Managed compute outside the VPC reaches NAT via VPC connectors; there is no clean route to draw.
  if (inNetwork) link('compute', 'nat', 'Outbound', true);
  link('database', 'dr_database', 'Async replication', true);

  const placedCost = new Set<ComponentId>(Object.values(COST_LINES).flat());
  const unplacedCosts = option.cost.lines
    .filter((l) => !placedCost.has(l.id))
    .map((l) => ({ service: l.service, detail: l.detail, monthly: l.monthly }));

  return {
    key: diagramKey(option),
    title: option.title,
    letter: option.letter,
    provider: option.provider,
    pattern,
    nodes,
    groups: groups.filter((g) => usedGroups.has(g.id)),
    edges,
    unplacedCosts,
    totalMonthly: option.cost.monthly,
  };
}

/** Applies user edits from the canvas on top of a generated diagram. */
export function applyOverrides(d: Diagram, o: DiagramOverrides | undefined): Diagram {
  if (!o) return d;
  const hidden = new Set(o.hidden ?? []);
  const nodes: DiagramNode[] = d.nodes
    .filter((n) => !hidden.has(n.id))
    .map((n) => ({
      ...n,
      ...(o.positions?.[n.id] ?? {}),
      label: o.labels?.[n.id]?.trim() || n.label,
    }));
  for (const note of o.notes ?? []) {
    if (hidden.has(note.id)) continue;
    nodes.push({
      id: note.id,
      type: 'note',
      label: 'Note',
      text: note.text,
      x: o.positions?.[note.id]?.x ?? note.x,
      y: o.positions?.[note.id]?.y ?? note.y,
      thirdParty: false,
      costs: [],
    });
  }
  const present = new Set(nodes.map((n) => n.id));
  const removed = new Set(o.removedEdges ?? []);
  const edges = [...d.edges, ...bridgeHidden(d.edges, hidden, present), ...(o.edges ?? []).map((e) => ({ ...e, userAdded: true }))]
    .filter((e) => !removed.has(e.id) && present.has(e.source) && present.has(e.target))
    .map((e) => (o.labels?.[`edge:${e.id}`] !== undefined ? { ...e, label: o.labels[`edge:${e.id}`] } : e));
  const used = new Set<string>();
  for (const n of nodes) {
    let g = d.groups.find((x) => x.id === n.group);
    while (g) {
      used.add(g.id);
      g = d.groups.find((x) => x.id === g!.parent);
    }
  }
  return { ...d, nodes, edges, groups: d.groups.filter((g) => used.has(g.id)) };
}

/**
 * When pass-through components (exactly one solid inbound and one solid outbound flow, such as a
 * CDN or WAF) are hidden, reconnect their neighbours so traffic still reads end to end — e.g.
 * hiding CDN and WAF yields Users → Load balancer. Hubs are never bridged, which would invent flows.
 */
function bridgeHidden(edges: DiagramEdge[], hidden: Set<string>, present: Set<string>): DiagramEdge[] {
  if (!hidden.size) return [];
  const solid = edges.filter((e) => !e.dashed);
  const inbound = (id: string) => solid.filter((e) => e.target === id);
  const outbound = (id: string) => solid.filter((e) => e.source === id);
  const passThrough = (id: string) => hidden.has(id) && inbound(id).length === 1 && outbound(id).length === 1;
  const existing = new Set(edges.map((e) => `${e.source}->${e.target}`));
  const bridges: DiagramEdge[] = [];
  for (const start of solid) {
    if (!present.has(start.source) || !passThrough(start.target)) continue;
    let cursor = start.target;
    const seen = new Set<string>();
    while (passThrough(cursor) && !seen.has(cursor)) {
      seen.add(cursor);
      cursor = outbound(cursor)[0]!.target;
    }
    const id = `${start.source}->${cursor}`;
    if (present.has(cursor) && !existing.has(id)) {
      existing.add(id);
      bridges.push({ id, source: start.source, target: cursor, label: start.label });
    }
  }
  return bridges;
}

export function hasOverrides(o: DiagramOverrides | undefined): boolean {
  if (!o) return false;
  return Boolean(
    Object.keys(o.positions ?? {}).length ||
      Object.keys(o.labels ?? {}).length ||
      o.hidden?.length ||
      o.notes?.length ||
      o.edges?.length ||
      o.removedEdges?.length,
  );
}

// ---- Geometry shared by every renderer ------------------------------------------------------

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const NOTE_W = 180;
export const NOTE_H = 90;

export function nodeRect(n: Pick<DiagramNode, 'x' | 'y' | 'type'>): Rect {
  return n.type === 'note' ? { x: n.x, y: n.y, w: NOTE_W, h: NOTE_H } : { x: n.x, y: n.y, w: NODE_W, h: NODE_H };
}

/** Bounds for every non-empty group, sized to fit members and nested groups. Outer groups first. */
export function groupBounds(d: Pick<Diagram, 'nodes' | 'groups'>): Map<string, Rect> {
  const out = new Map<string, Rect>();
  const depth = (g: DiagramGroup): number => (g.parent ? 1 + depth(d.groups.find((x) => x.id === g.parent)!) : 0);
  const sorted = [...d.groups].sort((a, b) => depth(b) - depth(a)); // innermost first
  for (const g of sorted) {
    const rects: Rect[] = d.nodes.filter((n) => n.group === g.id).map(nodeRect);
    for (const child of d.groups.filter((c) => c.parent === g.id)) {
      const r = out.get(child.id);
      if (r) rects.push(r);
    }
    if (!rects.length) continue;
    const minX = Math.min(...rects.map((r) => r.x));
    const minY = Math.min(...rects.map((r) => r.y));
    const maxX = Math.max(...rects.map((r) => r.x + r.w));
    const maxY = Math.max(...rects.map((r) => r.y + r.h));
    // Wide enough for the title (badge + ~7.2px per character at 12px semibold, with margin).
    const titleW = GROUP_LABEL_H + 16 + g.label.length * 7.2;
    out.set(g.id, {
      x: minX - GROUP_PAD,
      y: minY - GROUP_PAD - GROUP_LABEL_H,
      w: Math.max(maxX - minX + 2 * GROUP_PAD, titleW),
      h: maxY - minY + 2 * GROUP_PAD + GROUP_LABEL_H,
    });
  }
  const ordered = new Map<string, Rect>();
  for (const g of [...d.groups].sort((a, b) => depth(a) - depth(b))) {
    const r = out.get(g.id);
    if (r) ordered.set(g.id, r);
  }
  return ordered;
}

export type Side = 'left' | 'right' | 'top' | 'bottom';

export interface EdgeEnds {
  sx: number;
  sy: number;
  sSide: Side;
  tx: number;
  ty: number;
  tSide: Side;
}

function anchor(r: Rect, side: Side, isNote: boolean): { x: number; y: number } {
  if (isNote) {
    const cx = r.x + r.w / 2;
    const cy = r.y + r.h / 2;
    return side === 'left' ? { x: r.x, y: cy } : side === 'right' ? { x: r.x + r.w, y: cy } : side === 'top' ? { x: cx, y: r.y } : { x: cx, y: r.y + r.h };
  }
  // Service nodes connect at the icon tile; the bottom anchor sits below the label.
  const cx = r.x + r.w / 2;
  const tileMid = r.y + TILE_TOP + TILE / 2;
  switch (side) {
    case 'left':
      return { x: cx - TILE / 2 - 4, y: tileMid };
    case 'right':
      return { x: cx + TILE / 2 + 4, y: tileMid };
    case 'top':
      return { x: cx, y: r.y + TILE_TOP - 4 };
    case 'bottom':
      return { x: cx, y: r.y + r.h + 2 };
  }
}

/** Picks connection sides from the relative position of two nodes. */
export function edgeEnds(a: DiagramNode, b: DiagramNode): EdgeEnds {
  const ra = nodeRect(a);
  const rb = nodeRect(b);
  const dx = rb.x + rb.w / 2 - (ra.x + ra.w / 2);
  const dy = rb.y + rb.h / 2 - (ra.y + ra.h / 2);
  const horizontal = Math.abs(dx) > ra.w * 0.75 && Math.abs(dx) >= Math.abs(dy) * 0.6;
  const sSide: Side = horizontal ? (dx > 0 ? 'right' : 'left') : dy > 0 ? 'bottom' : 'top';
  const tSide: Side = horizontal ? (dx > 0 ? 'left' : 'right') : dy > 0 ? 'top' : 'bottom';
  const s = anchor(ra, sSide, a.type === 'note');
  const t = anchor(rb, tSide, b.type === 'note');
  return { sx: s.x, sy: s.y, sSide, tx: t.x, ty: t.y, tSide };
}

/** Corner points of the orthogonal route between two ends (start, two elbows, end). */
export function orthogonalPoints(e: EdgeEnds): [number, number][] {
  const horizontal = e.sSide === 'left' || e.sSide === 'right';
  return horizontal
    ? [
        [e.sx, e.sy],
        [(e.sx + e.tx) / 2, e.sy],
        [(e.sx + e.tx) / 2, e.ty],
        [e.tx, e.ty],
      ]
    : [
        [e.sx, e.sy],
        [e.sx, (e.sy + e.ty) / 2],
        [e.tx, (e.sy + e.ty) / 2],
        [e.tx, e.ty],
      ];
}

/** Orthogonal route with rounded corners plus a label anchor on the middle segment. */
export function orthogonalPath(e: EdgeEnds, radius = 8): { d: string; labelX: number; labelY: number } {
  const horizontal = e.sSide === 'left' || e.sSide === 'right';
  const pts = orthogonalPoints(e);
  let d = `M${pts[0]![0]},${pts[0]![1]}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const [px, py] = pts[i - 1]!;
    const [cx, cy] = pts[i]!;
    const [nx, ny] = pts[i + 1]!;
    const inLen = Math.hypot(cx - px, cy - py);
    const outLen = Math.hypot(nx - cx, ny - cy);
    const r = Math.min(radius, inLen / 2, outLen / 2);
    if (r < 0.5) {
      d += ` L${cx},${cy}`;
      continue;
    }
    const bx = cx - ((cx - px) / inLen) * r;
    const by = cy - ((cy - py) / inLen) * r;
    const ax = cx + ((nx - cx) / outLen) * r;
    const ay = cy + ((ny - cy) / outLen) * r;
    d += ` L${round(bx)},${round(by)} Q${cx},${cy} ${round(ax)},${round(ay)}`;
  }
  d += ` L${pts[3]![0]},${pts[3]![1]}`;
  // Straight runs often share their start with forking edges, so bias the label toward the target.
  const straight = horizontal ? Math.abs(e.sy - e.ty) < 1 : Math.abs(e.sx - e.tx) < 1;
  const t = straight ? 0.62 : 0.5;
  return { d, labelX: e.sx + (e.tx - e.sx) * t, labelY: e.sy + (e.ty - e.sy) * t };
}

const round = (n: number) => Math.round(n * 10) / 10;

export function diagramBounds(d: Pick<Diagram, 'nodes' | 'groups'>): Rect {
  const rects = [...d.nodes.map(nodeRect), ...groupBounds(d).values()];
  if (!rects.length) return { x: 0, y: 0, w: 100, h: 100 };
  const minX = Math.min(...rects.map((r) => r.x));
  const minY = Math.min(...rects.map((r) => r.y));
  const maxX = Math.max(...rects.map((r) => r.x + r.w));
  const maxY = Math.max(...rects.map((r) => r.y + r.h));
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}
