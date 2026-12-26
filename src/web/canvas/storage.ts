import type { DiagramOverrides } from '../../diagram/model';

const KEY = 'mca:diagrams:v1';

export type OverridesMap = Record<string, DiagramOverrides>;

export function loadOverrides(): OverridesMap {
  try {
    const raw = localStorage.getItem(KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as OverridesMap) : {};
  } catch {
    return {};
  }
}

export function saveOverrides(map: OverridesMap): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(map));
  } catch {
    // Best effort: storage may be full or disabled.
  }
}

/** Renders an SVG string to a PNG blob at the given pixel ratio. */
export async function svgToPng(svg: string, scale = 2): Promise<Blob> {
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
  try {
    const img = new Image();
    img.decoding = 'async';
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('Could not rasterise the diagram'));
      img.src = url;
    });
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(img.width * scale);
    canvas.height = Math.ceil(img.height * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas is not available in this browser');
    ctx.scale(scale, scale);
    ctx.drawImage(img, 0, 0);
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG encoding failed'))), 'image/png'),
    );
  } finally {
    URL.revokeObjectURL(url);
  }
}
