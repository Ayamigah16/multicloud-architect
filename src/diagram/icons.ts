/**
 * Original architecture icon set: white line glyphs on category-coloured tiles, following the
 * visual language of the major cloud icon libraries (colour = service category) without copying
 * any vendor artwork. Every glyph is drawn on a 24×24 grid with round strokes.
 *
 * Used by the interactive canvas, the static SVG renderer (proposal + SVG/PNG export) and as
 * embedded images in draw.io exports for providers without an official draw.io library.
 */

export type IconKind =
  | 'users'
  | 'cdn'
  | 'waf'
  | 'load_balancer'
  | 'api_gateway'
  | 'function'
  | 'container'
  | 'kubernetes'
  | 'control_plane'
  | 'vm'
  | 'database'
  | 'cache'
  | 'object_storage'
  | 'queue'
  | 'nat'
  | 'identity'
  | 'secrets'
  | 'posture'
  | 'logging'
  | 'iac'
  | 'dr';

export type IconCategory =
  | 'clients'
  | 'compute'
  | 'networking'
  | 'database'
  | 'storage'
  | 'integration'
  | 'security'
  | 'operations'
  | 'resilience';

export const CATEGORY_META: Record<IconCategory, { label: string; color: string }> = {
  clients: { label: 'Clients', color: '#232F3E' },
  compute: { label: 'Compute', color: '#ED7100' },
  networking: { label: 'Networking & edge', color: '#8C4FFF' },
  database: { label: 'Databases & caching', color: '#C925D1' },
  storage: { label: 'Storage', color: '#7AA116' },
  integration: { label: 'Integration', color: '#E7157B' },
  security: { label: 'Security & identity', color: '#DD344C' },
  operations: { label: 'Operations', color: '#01A88D' },
  resilience: { label: 'Resilience', color: '#147EBA' },
};

export const ICON_CATEGORY: Record<IconKind, IconCategory> = {
  users: 'clients',
  cdn: 'networking',
  waf: 'security',
  load_balancer: 'networking',
  api_gateway: 'networking',
  function: 'compute',
  container: 'compute',
  kubernetes: 'compute',
  control_plane: 'compute',
  vm: 'compute',
  database: 'database',
  cache: 'database',
  object_storage: 'storage',
  queue: 'integration',
  nat: 'networking',
  identity: 'security',
  secrets: 'security',
  posture: 'security',
  logging: 'operations',
  iac: 'operations',
  dr: 'resilience',
};

function polygon(cx: number, cy: number, r: number, sides: number, rotation = -Math.PI / 2): [number, number][] {
  return Array.from({ length: sides }, (_, i) => {
    const a = rotation + (i * 2 * Math.PI) / sides;
    return [+(cx + r * Math.cos(a)).toFixed(2), +(cy + r * Math.sin(a)).toFixed(2)];
  });
}

const helm = (() => {
  const outer = polygon(12, 12, 9, 7);
  const inner = polygon(12, 12, 2.6, 7);
  const ring = `M${outer.map(([x, y]) => `${x} ${y}`).join(' L')} Z`;
  const spokes = outer.map(([x, y], i) => `M${inner[i]![0]} ${inner[i]![1]} L${x} ${y}`).join(' ');
  return `<path d="${ring}"/><circle cx="12" cy="12" r="2.6"/><path d="${spokes}"/>`;
})();

const cog = (() => {
  const teeth = polygon(12, 12, 8.5, 8, 0)
    .map(([x, y], i) => {
      const [ix, iy] = polygon(12, 12, 5.6, 8, 0)[i]!;
      return `M${ix} ${iy} L${x} ${y}`;
    })
    .join(' ');
  return `<circle cx="12" cy="12" r="5.6"/><circle cx="12" cy="12" r="2.2"/><path d="${teeth}"/>`;
})();

/** Inner SVG markup for each glyph (stroke-only, drawn on a 24×24 grid). */
export const GLYPHS: Record<IconKind, string> = {
  users:
    '<circle cx="9" cy="8.5" r="3.2"/><path d="M3.5 19.5c0-3.4 2.5-6 5.5-6s5.5 2.6 5.5 6"/><circle cx="16.5" cy="9.5" r="2.5"/><path d="M15.5 13.7c.3-.1.7-.2 1-.2 2.4 0 4 2.1 4 5"/>',
  cdn: '<circle cx="12" cy="12" r="8.5"/><ellipse cx="12" cy="12" rx="3.6" ry="8.5"/><path d="M3.5 12h17M5 7.5h14M5 16.5h14"/>',
  waf: '<path d="M12 3l7.5 3v5.5c0 4.6-3.2 8.2-7.5 9.9-4.3-1.7-7.5-5.3-7.5-9.9V6L12 3z"/><path d="M6.5 9.5h11M6.5 13h11M8 16.5h8M12 9.5V13M9.5 13v3.5M14.5 13v3.5"/>',
  load_balancer:
    '<circle cx="5.5" cy="12" r="2.5"/><circle cx="18.5" cy="5.5" r="2.2"/><circle cx="18.5" cy="12" r="2.2"/><circle cx="18.5" cy="18.5" r="2.2"/><path d="M8 12h8.3M7.6 10.6l8.9-4M7.6 13.4l8.9 4"/>',
  api_gateway: '<path d="M8.5 6.5L3 12l5.5 5.5M15.5 6.5L21 12l-5.5 5.5M13.6 4.5l-3.2 15"/>',
  function: '<path d="M6.5 4h3.2l7.8 16h2M11.6 10.8L6 20"/>',
  container: '<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3z"/><path d="M4 7.5l8 4.5 8-4.5M12 12v9"/>',
  kubernetes: helm,
  control_plane: cog,
  vm: '<rect x="3.5" y="4" width="17" height="7" rx="1.5"/><rect x="3.5" y="13" width="17" height="7" rx="1.5"/><path d="M7 7.5h.01M7 16.5h.01M11 7.5h6M11 16.5h6"/>',
  database:
    '<ellipse cx="12" cy="6" rx="7" ry="2.8"/><path d="M5 6v12c0 1.5 3.1 2.8 7 2.8s7-1.3 7-2.8V6"/><path d="M5 12c0 1.5 3.1 2.8 7 2.8s7-1.3 7-2.8"/>',
  cache: '<rect x="3.5" y="3.5" width="17" height="17" rx="3"/><path d="M13.2 6L8.5 13h3.6l-1.2 5 4.7-7h-3.6l1.2-5z"/>',
  object_storage:
    '<ellipse cx="12" cy="6.2" rx="8" ry="2.6"/><path d="M4 6.2l2 12.3c.3 1.4 2.9 2.4 6 2.4s5.7-1 6-2.4l2-12.3"/><path d="M8.5 12.5h7"/>',
  queue:
    '<rect x="3" y="6" width="4.4" height="8" rx="1"/><rect x="9.8" y="6" width="4.4" height="8" rx="1"/><rect x="16.6" y="6" width="4.4" height="8" rx="1"/><path d="M4 18.5h15.5M17 16l2.5 2.5L17 21"/>',
  nat: '<path d="M13 4H5v16h8"/><path d="M10 12h10.5M17.5 8.5L21 12l-3.5 3.5"/>',
  identity:
    '<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="10.6" r="2.2"/><path d="M5.6 16.3c.6-1.5 1.9-2.4 3.4-2.4s2.8.9 3.4 2.4M14.5 10h4M14.5 13.5h3"/>',
  secrets: '<circle cx="8" cy="12" r="3.8"/><path d="M11.8 12H21M18 12v3.2M21 12v2.4"/>',
  posture:
    '<path d="M12 3l7.5 3v5.5c0 4.6-3.2 8.2-7.5 9.9-4.3-1.7-7.5-5.3-7.5-9.9V6L12 3z"/><path d="M7.8 11.8c1.1-1.9 2.5-2.9 4.2-2.9s3.1 1 4.2 2.9c-1.1 1.9-2.5 2.9-4.2 2.9s-3.1-1-4.2-2.9z"/><circle cx="12" cy="11.8" r="1.2"/>',
  logging: '<rect x="3" y="4" width="18" height="12.5" rx="1.5"/><path d="M6.5 12.5l3-3 3 2 4.5-4.5M9 20.5h6M12 16.5v4"/>',
  iac: '<path d="M6 3h8.5L19 7.5V21H6V3z"/><path d="M14.5 3v4.5H19M10.5 11.5l-2.5 2.5 2.5 2.5M14.5 11.5l2.5 2.5-2.5 2.5"/>',
  dr: '<path d="M19.5 12a7.5 7.5 0 0 1-13.1 5"/><path d="M4.5 12a7.5 7.5 0 0 1 13.1-5"/><path d="M18 3.5V7h-3.5M6 20.5V17h3.5"/>',
};

export function iconColor(kind: IconKind): string {
  return CATEGORY_META[ICON_CATEGORY[kind]].color;
}

/**
 * The icon tile as SVG markup positioned at (x, y) with the given size, for embedding inside a
 * larger SVG. Uses only presentation attributes so it renders identically everywhere.
 */
export function iconTile(kind: IconKind, x: number, y: number, size: number, opts: { thirdParty?: boolean } = {}): string {
  const r = Math.round(size * 0.16);
  const glyphScale = (size * 0.64) / 24;
  const offset = size * 0.18;
  // Stroke width is in glyph (24-unit) space, so it scales with the tile automatically.
  const strokeWidth = 1.6;
  const ring = opts.thirdParty
    ? `<rect x="-3" y="-3" width="${size + 6}" height="${size + 6}" rx="${r + 3}" fill="none" stroke="${iconColor(kind)}" stroke-width="1.5" stroke-dasharray="4 3"/>`
    : '';
  return `<g transform="translate(${x},${y})">${ring}<rect width="${size}" height="${size}" rx="${r}" fill="${iconColor(
    kind,
  )}"/><g transform="translate(${offset},${offset}) scale(${glyphScale.toFixed(4)})" fill="none" stroke="#fff" stroke-width="${strokeWidth.toFixed(
    2,
  )}" stroke-linecap="round" stroke-linejoin="round">${GLYPHS[kind]}</g></g>`;
}

/** A standalone SVG document of one icon tile (used for draw.io image cells and favicons). */
export function iconSvgDocument(kind: IconKind, size = 48): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">${iconTile(kind, 0, 0, size)}</svg>`;
}
