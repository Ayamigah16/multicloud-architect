import type { ArchitectureOption } from '../core/engine';
import { shortLabel } from '../diagram/model';

export { escapeXml, wrap } from '../diagram/text';


/** Mermaid flowchart for Markdown outputs (renders natively on GitHub, GitLab, Notion, Obsidian). */
export function architectureMermaid(option: ArchitectureOption): string {
  const q = (s: string) => `"${shortLabel(s).replaceAll('"', '#quot;')}"`;
  const lines = ['flowchart LR', '  users(["Users & client apps"])'];
  const chain: string[] = ['users'];
  option.components
    .filter((c) => c.layer === 'Edge' || c.layer === 'Ingress' || c.layer === 'Compute')
    .forEach((c, i) => {
      const id = `${c.layer.toLowerCase()}${i}`;
      lines.push(`  ${id}[${q(c.service)}]`);
      chain.push(id);
    });
  lines.push(`  ${chain.join(' --> ')}`);
  const last = chain[chain.length - 1]!;
  option.components
    .filter((c) => c.layer === 'Data')
    .forEach((c, i) => {
      const id = `data${i}`;
      lines.push(`  ${id}[(${q(c.service)})]`);
      lines.push(`  ${last} --> ${id}`);
    });
  return lines.join('\n');
}
