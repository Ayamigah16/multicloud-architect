import { DEFAULT_REQUIREMENTS, deepMerge, type RequirementsInput } from '../core/requirements';
import healthcare from '../../examples/healthcare-saas.json';
import fintech from '../../examples/eu-fintech.json';
import startup from '../../examples/startup-mvp.json';

const STORAGE_KEY = 'mca:requirements:v1';

export const EXAMPLES: { id: string; label: string; data: RequirementsInput }[] = [
  { id: 'startup', label: 'Startup MVP (lean budget)', data: fromJson(startup) },
  { id: 'healthcare', label: 'Healthcare SaaS (HIPAA)', data: fromJson(healthcare) },
  { id: 'fintech', label: 'EU fintech (PCI DSS + GDPR)', data: fromJson(fintech) },
];

export function fromJson(value: unknown): RequirementsInput {
  return deepMerge(DEFAULT_REQUIREMENTS, value ?? {});
}

/** Immutable update of a nested value by path. */
export function setIn<T>(obj: T, path: readonly string[], value: unknown): T {
  if (path.length === 0) return value as T;
  const [head, ...rest] = path as [string, ...string[]];
  const source = (obj ?? {}) as Record<string, unknown>;
  return { ...source, [head]: setIn(source[head], rest, value) } as T;
}

export function loadDraft(): RequirementsInput {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return fromJson(JSON.parse(raw));
  } catch {
    // Corrupt or inaccessible storage — fall back to defaults.
  }
  return structuredClone(DEFAULT_REQUIREMENTS);
}

export function saveDraft(draft: RequirementsInput): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(draft));
  } catch {
    // Storage full or disabled (private mode); autosave is best-effort.
  }
}

export function download(filename: string, content: string, mime: string): void {
  const url = URL.createObjectURL(new Blob([content], { type: mime }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Opens the browser print dialog for an HTML document (users choose "Save as PDF"). */
export function printHtml(html: string): void {
  const frame = document.createElement('iframe');
  frame.style.position = 'fixed';
  frame.style.width = '0';
  frame.style.height = '0';
  frame.style.border = '0';
  frame.srcdoc = html;
  frame.onload = () => {
    frame.contentWindow?.focus();
    frame.contentWindow?.print();
    setTimeout(() => frame.remove(), 60_000);
  };
  document.body.appendChild(frame);
}

export function fileSlug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80) || 'proposal';
}
