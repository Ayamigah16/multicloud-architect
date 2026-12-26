export { renderHtml, type HtmlOptions } from './html';
export { renderMarkdown } from './markdown';
export { architectureMermaid } from './diagram';

import type { Proposal } from '../core/engine';

export function renderJson(p: Proposal): string {
  return `${JSON.stringify(p, null, 2)}\n`;
}
