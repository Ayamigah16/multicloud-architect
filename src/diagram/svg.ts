import { usd } from '../core/format';
import { CATEGORY_META, ICON_CATEGORY, iconTile, type IconCategory } from './icons';
import {
  GROUP_LABEL_H,
  NODE_W,
  TILE,
  TILE_TOP,
  diagramBounds,
  edgeEnds,
  groupBounds,
  nodeRect,
  orthogonalPath,
  type Diagram,
  type DiagramGroup,
  type DiagramNode,
} from './model';
import { escapeXml as esc, wrap } from './text';

export interface SvgOptions {
  /** Adds a title line above the diagram (used for standalone exports). */
  title?: boolean;
  /** Adds a colour legend of the icon categories used. */
  legend?: boolean;
  /** Prefix for element ids, so several diagrams can share one HTML page. */
  idPrefix?: string;
  className?: string;
}

const MARGIN = 24;
const FONT = "'Inter','Segoe UI',system-ui,-apple-system,sans-serif";

const GROUP_FILL: Record<DiagramGroup['kind'], string> = {
  cloud: '#FCFCFD',
  region: 'none',
  network: '#F8F5FF',
  shared: '#F7F8FA',
  third_party: '#FFFFFF',
  dr: '#F5F9FD',
};

/** Renders a diagram as a self-contained SVG document (no external fonts, images or CSS). */
export function renderDiagramSvg(d: Diagram, opts: SvgOptions = {}): string {
  const id = (s: string) => `${opts.idPrefix ?? `d${d.letter}`}-${s}`;
  const bounds = diagramBounds(d);
  const titleH = opts.title ? 40 : 0;
  const categories = [...new Set(d.nodes.filter((n) => n.icon).map((n) => ICON_CATEGORY[n.icon!]))];
  const legendH = opts.legend && categories.length ? 34 : 0;
  const ox = MARGIN - bounds.x;
  const oy = MARGIN + titleH - bounds.y;
  const width = Math.ceil(bounds.w + 2 * MARGIN);
  const height = Math.ceil(bounds.h + 2 * MARGIN + titleH + legendH);
  const parts: string[] = [];

  if (opts.title) {
    parts.push(
      `<text x="${MARGIN}" y="${MARGIN + 6}" font-family="${FONT}" font-size="17" font-weight="700" fill="#18212f">Option ${esc(d.letter)} — ${esc(d.title)}</text>`,
      `<text x="${MARGIN}" y="${MARGIN + 25}" font-family="${FONT}" font-size="12" fill="#657187">${esc(d.provider.name)} · estimated ${esc(usd(d.totalMonthly))}/month</text>`,
    );
  }

  const nodesById = new Map(d.nodes.map((n) => [n.id, n]));
  parts.push(`<g transform="translate(${ox},${oy})">`);

  // Containers, outermost first so nested ones draw on top.
  for (const [gid, r] of groupBounds(d)) {
    const g = d.groups.find((x) => x.id === gid)!;
    parts.push(
      `<rect x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" rx="${g.kind === 'cloud' ? 6 : 4}" fill="${GROUP_FILL[g.kind]}" stroke="${g.stroke}" stroke-width="${
        g.kind === 'cloud' ? 1.6 : 1.2
      }"${g.dashed ? ' stroke-dasharray="6 4"' : ''}/>`,
      `<rect x="${r.x}" y="${r.y}" width="${GROUP_LABEL_H - 4}" height="${GROUP_LABEL_H - 4}" rx="2" fill="${g.stroke}"/>`,
      `<text x="${r.x + GROUP_LABEL_H + 4}" y="${r.y + 15}" font-family="${FONT}" font-size="12" font-weight="600" fill="${
        g.kind === 'cloud' ? '#18212f' : '#3d4a5c'
      }">${esc(g.label)}</text>`,
    );
  }

  // Edges under nodes; labels above edges.
  const labels: string[] = [];
  for (const e of d.edges) {
    const a = nodesById.get(e.source);
    const b = nodesById.get(e.target);
    if (!a || !b) continue;
    const { d: path, labelX, labelY } = orthogonalPath(edgeEnds(a, b));
    parts.push(
      `<path d="${path}" fill="none" stroke="#7b8598" stroke-width="1.4"${e.dashed ? ' stroke-dasharray="5 4"' : ''} marker-end="url(#${id('arrow')})"/>`,
    );
    if (e.label) {
      const w = e.label.length * 6.2 + 10;
      labels.push(
        `<rect x="${labelX - w / 2}" y="${labelY - 9}" width="${w}" height="17" rx="3" fill="#fff" stroke="#e2e6ee"/>`,
        `<text x="${labelX}" y="${labelY + 3.5}" font-family="${FONT}" font-size="10.5" fill="#4b5568" text-anchor="middle">${esc(e.label)}</text>`,
      );
    }
  }
  parts.push(...labels);

  for (const n of d.nodes) parts.push(n.type === 'note' ? renderNote(n) : renderService(n));
  parts.push('</g>');

  if (legendH) {
    let lx = MARGIN;
    const ly = height - MARGIN + 4;
    for (const c of categories as IconCategory[]) {
      const meta = CATEGORY_META[c];
      parts.push(
        `<rect x="${lx}" y="${ly - 10}" width="12" height="12" rx="3" fill="${meta.color}"/>`,
        `<text x="${lx + 17}" y="${ly}" font-family="${FONT}" font-size="11" fill="#4b5568">${esc(meta.label)}</text>`,
      );
      lx += 30 + meta.label.length * 6.4;
    }
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${esc(
    `Architecture diagram: ${d.title}`,
  )}"${opts.className ? ` class="${esc(opts.className)}"` : ''}>
<defs><marker id="${id('arrow')}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#7b8598"/></marker></defs>
<rect width="${width}" height="${height}" fill="#ffffff"/>
${parts.join('\n')}
</svg>`;
}

function renderService(n: DiagramNode): string {
  const r = nodeRect(n);
  const cx = r.x + r.w / 2;
  const tile = iconTile(n.icon ?? 'container', cx - TILE / 2, r.y + TILE_TOP, TILE, { thirdParty: n.thirdParty });
  const lines = wrap(n.label, Math.floor(NODE_W / 6.4), 2);
  let y = r.y + TILE_TOP + TILE + 16;
  const text: string[] = lines.map((line) => {
    const t = `<text x="${cx}" y="${y}" font-family="${FONT}" font-size="12" font-weight="600" fill="#18212f" text-anchor="middle">${esc(line)}</text>`;
    y += 14;
    return t;
  });
  if (n.sublabel) {
    text.push(
      `<text x="${cx}" y="${y}" font-family="${FONT}" font-size="10.5" fill="#657187" text-anchor="middle">${esc(
        wrap(n.sublabel, Math.floor(NODE_W / 5.6), 1)[0] ?? '',
      )}</text>`,
    );
    y += 13;
  }
  if (n.thirdParty) {
    text.push(
      `<text x="${cx}" y="${y}" font-family="${FONT}" font-size="10" font-style="italic" fill="#8a5300" text-anchor="middle">third-party</text>`,
    );
  }
  return `<g>${tile}${text.join('')}</g>`;
}

function renderNote(n: DiagramNode): string {
  const r = nodeRect(n);
  const fold = 14;
  const lines = wrap(n.text ?? '', 26, 5);
  return `<g><path d="M${r.x},${r.y} H${r.x + r.w - fold} L${r.x + r.w},${r.y + fold} V${r.y + r.h} H${r.x} Z" fill="#FFF4C2" stroke="#D6B656"/><path d="M${
    r.x + r.w - fold
  },${r.y} V${r.y + fold} H${r.x + r.w}" fill="none" stroke="#D6B656"/>${lines
    .map(
      (l, i) =>
        `<text x="${r.x + 10}" y="${r.y + 20 + i * 14}" font-family="${FONT}" font-size="11.5" fill="#5c4a12">${esc(l)}</text>`,
    )
    .join('')}</g>`;
}
