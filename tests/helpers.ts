import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { deepMerge, requireValid, DEFAULT_REQUIREMENTS, type PartialRequirements, type Requirements } from '../src/core/requirements';

export const FIXED_NOW = new Date('2026-11-24T09:00:00Z');

export function req(overrides: PartialRequirements = {}): Requirements {
  return requireValid(deepMerge(DEFAULT_REQUIREMENTS, overrides));
}

export function example(name: 'healthcare-saas' | 'eu-fintech' | 'startup-mvp'): unknown {
  const path = fileURLToPath(new URL(`../examples/${name}.json`, import.meta.url));
  return JSON.parse(readFileSync(path, 'utf8'));
}

export const EXAMPLE_NAMES = ['healthcare-saas', 'eu-fintech', 'startup-mvp'] as const;
