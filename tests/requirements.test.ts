import { describe, expect, it } from 'vitest';
import { DEFAULT_REQUIREMENTS, deepMerge, parseRequirements } from '../src/core/requirements';

describe('parseRequirements', () => {
  it('accepts the defaults', () => {
    expect(parseRequirements(DEFAULT_REQUIREMENTS).ok).toBe(true);
  });

  it('fills omitted fields from defaults', () => {
    const r = parseRequirements({ project: { client: 'Globex' }, budget: { monthlyUsd: 900 } });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.project.client).toBe('Globex');
    expect(r.value.project.name).toBe(DEFAULT_REQUIREMENTS.project.name);
    expect(r.value.budget.monthlyUsd).toBe(900);
    expect(r.value.team.providerSkills.aws).toBe(DEFAULT_REQUIREMENTS.team.providerSkills.aws);
  });

  it('reports field paths for invalid input', () => {
    const r = parseRequirements({
      project: { client: '' },
      budget: { monthlyUsd: 0 },
      compliance: { frameworks: ['made-up'] },
      branding: { accentColor: 'red;} body{display:none' },
    });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    const paths = r.errors.map((e) => e.path);
    expect(paths).toContain('project.client');
    expect(paths).toContain('budget.monthlyUsd');
    expect(paths).toContain('compliance.frameworks.0');
    expect(paths).toContain('branding.accentColor');
  });

  it('rejects unsupported availability targets and skill levels', () => {
    const r = parseRequirements({ scale: { availabilityTarget: 99.7 }, team: { providerSkills: { aws: 7 } } });
    expect(r.ok).toBe(false);
  });
});

describe('deepMerge', () => {
  it('replaces arrays rather than concatenating them', () => {
    const merged = deepMerge({ a: [1, 2], b: { c: 1, d: 2 } }, { a: [3], b: { d: 5 } });
    expect(merged).toEqual({ a: [3], b: { c: 1, d: 5 } });
  });

  it('does not mutate the base object', () => {
    const base = { a: { b: 1 } };
    deepMerge(base, { a: { b: 2 } });
    expect(base.a.b).toBe(1);
  });
});
