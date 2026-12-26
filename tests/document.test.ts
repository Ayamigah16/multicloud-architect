import { describe, expect, it } from 'vitest';
import { generateProposal } from '../src/core/engine';
import { renderHtml, renderJson, renderMarkdown } from '../src/document/index';
import { wrap } from '../src/document/diagram';
import { cell } from '../src/document/markdown';
import { EXAMPLE_NAMES, FIXED_NOW, example } from './helpers';

const gen = (input: unknown) => generateProposal(input, { now: FIXED_NOW });

describe('renderHtml', () => {
  it.each(EXAMPLE_NAMES)('renders every section for %s without leaking placeholders', (name) => {
    const p = gen(example(name));
    const html = renderHtml(p);
    expect(html.startsWith('<!doctype html>')).toBe(true);
    for (const o of p.options) {
      expect(html).toContain(`id="option-${o.letter.toLowerCase()}"`);
      expect(html).toContain(o.title);
    }
    for (const id of ['summary', 'requirements', 'comparison', 'next-steps', 'appendix-a', 'appendix-b']) {
      expect(html).toContain(`id="${id}"`);
    }
    expect(html.match(/<svg /g)?.length).toBe(p.options.length);
    expect(html).not.toMatch(/undefined|NaN|\[object Object\]/);
  });

  it('escapes user-supplied text', () => {
    const html = renderHtml(
      gen({
        project: { client: '<script>alert(1)</script>', name: 'A & B "quoted"', summary: '<img src=x onerror=alert(1)>' },
        consultant: { company: "O'Brien <Cloud>" },
      }),
    );
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('A &amp; B &quot;quoted&quot;');
    expect(html).toContain('O&#39;Brien &lt;Cloud&gt;');
  });

  it('applies the branding accent colour', () => {
    expect(renderHtml(gen({ branding: { accentColor: '#123abc' } }))).toContain('--accent:#123abc');
  });

  it('includes engagement fees when a day rate is set', () => {
    expect(renderHtml(gen({ consultant: { dailyRateUsd: 1000 } }))).toContain('professional services are estimated');
    expect(renderHtml(gen({}))).not.toContain('professional services are estimated');
  });

  it('still renders a useful document when no option is viable', () => {
    const html = renderHtml(gen({ preferences: { excludedProviders: ['aws', 'gcp', 'azure', 'oci', 'digitalocean'] } }));
    expect(html).toContain('No design satisfied every hard constraint');
    expect(html).not.toContain('id="comparison"');
  });
});

describe('renderMarkdown', () => {
  it.each(EXAMPLE_NAMES)('renders a complete Markdown proposal for %s', (name) => {
    const p = gen(example(name));
    const md = renderMarkdown(p);
    expect(md).toMatch(/^# /);
    expect(md.match(/```mermaid/g)?.length).toBe(p.options.length);
    expect(md).toContain('## Appendix B — Assumptions & methodology');
    expect(md).not.toMatch(/undefined|NaN|\[object Object\]/);
  });

  it('escapes table-breaking characters', () => {
    expect(cell('a | b\nc')).toBe('a \\| b c');
  });
});

describe('renderJson', () => {
  it('round-trips the proposal', () => {
    const p = gen({});
    expect(JSON.parse(renderJson(p))).toEqual(JSON.parse(JSON.stringify(p)));
  });
});

describe('wrap', () => {
  it('wraps on word boundaries and truncates with an ellipsis', () => {
    expect(wrap('Amazon RDS for PostgreSQL', 12)).toEqual(['Amazon RDS', 'for', 'PostgreSQL']);
    const lines = wrap('one two three four five six seven', 5, 2);
    expect(lines).toHaveLength(2);
    expect(lines[1]!.endsWith('…')).toBe(true);
  });
});
