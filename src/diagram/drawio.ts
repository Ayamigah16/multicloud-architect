/**
 * draw.io (diagrams.net) export.
 *
 * AWS and Azure nodes reference draw.io's built-in official icon libraries by name
 * (`mxgraph.aws4.*` stencils and `img/lib/azure2/*` icons), so the file opens with the genuine
 * vendor icons without this project bundling them. Every name below was checked against the
 * draw.io sidebar sources (jgraph/drawio, Sidebar-AWS4.js / Sidebar-Azure2.js). Google Cloud,
 * OCI and DigitalOcean have no named stencils in draw.io, so those nodes — and any third-party
 * service — embed this project's own icons as SVG images.
 */
import { iconSvgDocument, type IconKind } from './icons';
import {
  NODE_W,
  NOTE_H,
  NOTE_W,
  TILE,
  TILE_TOP,
  diagramBounds,
  edgeEnds,
  groupBounds,
  type Diagram,
  type DiagramGroup,
  type DiagramNode,
  type Side,
} from './model';
import { escapeXml, wrap } from './text';

const AWS_ICON_BASE =
  'sketch=0;outlineConnect=0;fontColor=#232F3E;gradientColor=none;strokeColor=#ffffff;dashed=0;verticalLabelPosition=bottom;verticalAlign=top;align=center;html=1;fontSize=12;fontStyle=0;aspect=fixed;';
const AWS_SHAPE_BASE =
  'sketch=0;outlineConnect=0;fontColor=#232F3E;gradientColor=none;strokeColor=none;dashed=0;verticalLabelPosition=bottom;verticalAlign=top;align=center;html=1;fontSize=12;fontStyle=0;aspect=fixed;pointerEvents=1;';
const AWS_GROUP_BASE =
  'outlineConnect=0;gradientColor=none;html=1;whiteSpace=wrap;fontSize=12;fontStyle=0;container=1;pointerEvents=0;collapsible=0;recursiveResize=0;shape=mxgraph.aws4.group;';

/** [resource icon name, category fill] — resource icons draw a white glyph on a coloured tile. */
const AWS_RESOURCE: Partial<Record<IconKind, [string, string]>> = {
  function: ['lambda', '#ED7100'],
  container: ['fargate', '#ED7100'],
  kubernetes: ['eks', '#ED7100'],
  control_plane: ['eks', '#ED7100'],
  vm: ['ec2', '#ED7100'],
  api_gateway: ['api_gateway', '#8C4FFF'],
  cdn: ['cloudfront', '#8C4FFF'],
  database: ['rds', '#C925D1'],
  cache: ['elasticache', '#C925D1'],
  object_storage: ['s3', '#7AA116'],
  queue: ['sqs', '#E7157B'],
  waf: ['waf', '#DD344C'],
  secrets: ['secrets_manager', '#DD344C'],
  posture: ['guardduty', '#DD344C'],
  identity: ['single_sign_on', '#DD344C'],
  logging: ['cloudwatch_2', '#E7157B'],
};
/** Standalone AWS shapes (not tiles). */
const AWS_SHAPE: Partial<Record<IconKind, [string, string]>> = {
  load_balancer: ['application_load_balancer', '#8C4FFF'],
  nat: ['nat_gateway', '#8C4FFF'],
  users: ['users', '#232F3D'],
};

const AZURE_ICON: Partial<Record<IconKind, string>> = {
  function: 'compute/Function_Apps.svg',
  container: 'other/Worker_Container_App.svg',
  kubernetes: 'compute/Kubernetes_Services.svg',
  control_plane: 'compute/Kubernetes_Services.svg',
  vm: 'compute/VM_Scale_Sets.svg',
  api_gateway: 'app_services/API_Management_Services.svg',
  load_balancer: 'networking/Application_Gateways.svg',
  cdn: 'networking/Front_Doors.svg',
  database: 'databases/Azure_Database_PostgreSQL_Server.svg',
  cache: 'databases/Azure_Managed_Redis.svg',
  object_storage: 'storage/Storage_Accounts.svg',
  queue: 'integration/Service_Bus.svg',
  waf: 'networking/Web_Application_Firewall_Policies_WAF.svg',
  nat: 'networking/NAT.svg',
  logging: 'management_governance/Monitor.svg',
  secrets: 'security/Key_Vaults.svg',
  posture: 'security/Azure_Defender.svg',
  identity: 'other/Entra_Identity.svg',
  users: 'identity/Users.svg',
};

const AWS_GROUP: Partial<Record<DiagramGroup['kind'], string>> = {
  cloud: 'grIcon=mxgraph.aws4.group_aws_cloud_alt;strokeColor=#232F3E;fillColor=none;verticalAlign=top;align=left;spacingLeft=30;fontColor=#232F3E;dashed=0;',
  region: 'grIcon=mxgraph.aws4.group_region;strokeColor=#00A4A6;fillColor=none;verticalAlign=top;align=left;spacingLeft=30;fontColor=#147EBA;dashed=1;',
  network: 'grIcon=mxgraph.aws4.group_vpc2;strokeColor=#8C4FFF;fillColor=none;verticalAlign=top;align=left;spacingLeft=30;fontColor=#AAB7B8;dashed=0;',
};

/** Relative connection point on a cell's perimeter for each side. */
const SIDE_POINT: Record<Side, [number, number]> = {
  left: [0, 0.5],
  right: [1, 0.5],
  top: [0.5, 0],
  bottom: [0.5, 1],
};
/** Approximate height of the label rendered beneath an icon. */
function labelDepth(n: DiagramNode): number {
  if (n.type === 'note') return 0;
  const lines = wrap(n.label, 22, 2).length;
  return 6 + lines * 15 + (n.sublabel || n.thirdParty ? 13 : 0);
}

/**
 * Connection point for one end of an edge. Ports on an icon's bottom are pushed below its label
 * (exitDy/entryDy) so vertical edges don't run through the text.
 */
const port = (prefix: 'exit' | 'entry', side: Side, n: DiagramNode) =>
  `${prefix}X=${SIDE_POINT[side][0]};${prefix}Y=${SIDE_POINT[side][1]};${
    // Perimeter projection would snap the point back onto the icon, so disable it for offset ports.
    side === 'bottom' && labelDepth(n) ? `${prefix}Dy=${labelDepth(n)};${prefix}Perimeter=0;` : ''
  }`;

function base64(s: string): string {
  // The icon SVG is ASCII, so btoa (available in browsers and Node ≥ 16) is safe.
  return btoa(s);
}

function iconStyle(d: Diagram, n: DiagramNode): string {
  const kind = n.icon ?? 'container';
  // Third-party services never get the hosting provider's icon.
  if (!n.thirdParty && d.provider.id === 'aws') {
    const res = AWS_RESOURCE[kind];
    if (res) return `${AWS_ICON_BASE}fillColor=${res[1]};shape=mxgraph.aws4.resourceIcon;resIcon=mxgraph.aws4.${res[0]};`;
    const shape = AWS_SHAPE[kind];
    if (shape) return `${AWS_SHAPE_BASE}fillColor=${shape[1]};shape=mxgraph.aws4.${shape[0]};`;
  }
  if (!n.thirdParty && d.provider.id === 'azure') {
    const img = AZURE_ICON[kind];
    if (img) {
      return `image;aspect=fixed;html=1;align=center;fontSize=12;verticalLabelPosition=bottom;verticalAlign=top;image=img/lib/azure2/${img};`;
    }
  }
  // draw.io's convention for inline SVG: "data:image/svg+xml," followed by base64 (no ";base64",
  // because ';' separates style entries).
  return `shape=image;verticalLabelPosition=bottom;verticalAlign=top;aspect=fixed;imageAspect=0;html=1;align=center;fontSize=12;${
    n.thirdParty ? 'dashed=1;' : ''
  }image=data:image/svg+xml,${base64(iconSvgDocument(kind, 48))};`;
}

function groupStyle(d: Diagram, g: DiagramGroup): string {
  const aws = d.provider.id === 'aws' ? AWS_GROUP[g.kind] : undefined;
  if (aws) return `${AWS_GROUP_BASE}${aws}`;
  const fill = g.kind === 'network' ? '#F8F5FF' : g.kind === 'shared' ? '#F7F8FA' : 'none';
  return `rounded=1;arcSize=2;whiteSpace=wrap;html=1;container=1;pointerEvents=0;collapsible=0;recursiveResize=0;fillColor=${fill};strokeColor=${g.stroke};strokeWidth=${
    g.kind === 'cloud' ? 2 : 1
  };dashed=${g.dashed ? 1 : 0};verticalAlign=top;align=left;spacingLeft=10;spacingTop=2;fontStyle=1;fontSize=12;fontColor=#232F3E;`;
}

/** Cell value: HTML label (draw.io `html=1`), escaped for HTML here and for XML on output. */
function nodeValue(n: DiagramNode): string {
  if (n.type === 'note') return (n.text ?? '').split('\n').map(escapeXml).join('<br>');
  const lines = wrap(n.label, 22, 2).map(escapeXml);
  const extra = [n.sublabel, n.thirdParty ? 'third-party' : undefined].filter(Boolean) as string[];
  const sub = extra.length
    ? `<br><font style="font-size:10px" color="#657187">${escapeXml(extra.join(' · '))}</font>`
    : '';
  return `<b>${lines.join('<br>')}</b>${sub}`;
}

export interface DrawioOptions {
  /** ISO timestamp recorded in the file header. */
  modified?: string;
}

/** Renders one or more diagrams as a .drawio file, one page per diagram. */
export function renderDrawio(diagrams: Diagram[], opts: DrawioOptions = {}): string {
  const pages = diagrams.map((d) => renderPage(d)).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<mxfile host="multicloud-architect" modified="${escapeXml(opts.modified ?? new Date().toISOString())}" agent="multicloud-architect" type="device">
${pages}
</mxfile>
`;
}

function renderPage(d: Diagram): string {
  const bounds = diagramBounds(d);
  const ox = 40 - bounds.x;
  const oy = 40 - bounds.y;
  const gb = groupBounds(d);
  const cellId = (kind: 'g' | 'n', id: string) => `${d.letter.toLowerCase()}-${kind}-${id.replace(/[^A-Za-z0-9_-]/g, '_')}`;
  const cells: string[] = [];

  // Containers: draw.io child geometry is relative to the parent container.
  for (const [gid, r] of gb) {
    const g = d.groups.find((x) => x.id === gid)!;
    const parentRect = g.parent ? gb.get(g.parent) : undefined;
    const px = parentRect ? r.x - parentRect.x : r.x + ox;
    const py = parentRect ? r.y - parentRect.y : r.y + oy;
    cells.push(
      `<mxCell id="${cellId('g', gid)}" value="${escapeXml(g.label)}" style="${escapeXml(groupStyle(d, g))}" vertex="1" parent="${
        g.parent && parentRect ? cellId('g', g.parent) : '1'
      }"><mxGeometry x="${px}" y="${py}" width="${r.w}" height="${r.h}" as="geometry"/></mxCell>`,
    );
  }

  const NOTE_STYLE =
    'shape=note;whiteSpace=wrap;html=1;backgroundOutline=1;size=14;fillColor=#FFF4C2;strokeColor=#D6B656;fontColor=#5C4A12;align=left;verticalAlign=top;spacingLeft=8;spacingTop=4;fontSize=11;';
  for (const n of d.nodes) {
    const parentRect = n.group ? gb.get(n.group) : undefined;
    const isNote = n.type === 'note';
    // Service icons are 48×48 at the tile position; the label renders below the icon.
    const ax = isNote ? n.x : n.x + (NODE_W - TILE) / 2;
    const ay = isNote ? n.y : n.y + TILE_TOP;
    const x = parentRect ? ax - parentRect.x : ax + ox;
    const y = parentRect ? ay - parentRect.y : ay + oy;
    const [w, h] = isNote ? [NOTE_W, NOTE_H] : [TILE, TILE];
    cells.push(
      `<mxCell id="${cellId('n', n.id)}" value="${escapeXml(nodeValue(n))}" style="${escapeXml(
        isNote ? NOTE_STYLE : iconStyle(d, n),
      )}" vertex="1" parent="${parentRect ? cellId('g', n.group!) : '1'}"><mxGeometry x="${x}" y="${y}" width="${w}" height="${h}" as="geometry"/></mxCell>`,
    );
  }

  const byId = new Map(d.nodes.map((n) => [n.id, n]));
  d.edges.forEach((e, i) => {
    const a = byId.get(e.source);
    const b = byId.get(e.target);
    if (!a || !b) return;
    const ends = edgeEnds(a, b);
    const style = `edgeStyle=orthogonalEdgeStyle;rounded=1;orthogonalLoop=1;jettySize=auto;html=1;endArrow=block;endFill=1;strokeColor=#7B8598;strokeWidth=1.5;fontSize=10;fontColor=#4B5568;labelBackgroundColor=#ffffff;${
      e.dashed ? 'dashed=1;' : ''
    }${port('exit', ends.sSide, a)}${port('entry', ends.tSide, b)}`;
    cells.push(
      `<mxCell id="${d.letter.toLowerCase()}-e-${i}" value="${escapeXml(e.label ?? '')}" style="${escapeXml(style)}" edge="1" parent="1" source="${cellId(
        'n',
        e.source,
      )}" target="${cellId('n', e.target)}"><mxGeometry relative="1" as="geometry"/></mxCell>`,
    );
  });

  const pageW = Math.ceil(bounds.w + 80);
  const pageH = Math.ceil(bounds.h + 80);
  return `<diagram id="option-${d.letter.toLowerCase()}" name="${escapeXml(`Option ${d.letter} – ${d.title}`)}">
<mxGraphModel dx="${pageW}" dy="${pageH}" grid="1" gridSize="10" guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="1" pageScale="1" pageWidth="${pageW}" pageHeight="${pageH}" math="0" shadow="0">
<root>
<mxCell id="0"/>
<mxCell id="1" parent="0"/>
${cells.join('\n')}
</root>
</mxGraphModel>
</diagram>`;
}
