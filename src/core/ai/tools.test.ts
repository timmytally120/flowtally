import { describe, expect, it } from 'vitest';
import { AI_TOOL_DEFS, toolsFor } from './tools';
import { systemPrompt } from './prompts';

function checkStrict(schema: unknown, path: string): void {
  if (typeof schema !== 'object' || schema === null) return;
  const s = schema as Record<string, unknown>;
  const types = Array.isArray(s.type) ? s.type : [s.type];
  if (types.includes('object')) {
    const props = Object.keys((s.properties as object | undefined) ?? {});
    expect(s.additionalProperties, `${path} additionalProperties`).toBe(false);
    expect([...((s.required as string[] | undefined) ?? [])].sort(), `${path} required`).toEqual(
      props.sort(),
    );
    for (const [k, v] of Object.entries((s.properties as object | undefined) ?? {})) {
      checkStrict(v, `${path}.${k}`);
    }
  }
  if (s.items) checkStrict(s.items, `${path}[]`);
}

describe('tools', () => {
  it('lists tools in a fixed order per feature', () => {
    const names = (f: Parameters<typeof toolsFor>[0]): string[] => toolsFor(f).map((t) => t.name);
    expect(names('suggest')).toEqual(['search_substances', 'propose_mapping']);
    expect(names('search')).toEqual(['search_processes', 'search_substances', 'get_process']);
    expect(names('equivalents')).toEqual(['search_processes', 'get_process']);
    expect(names('map-gaps')).toEqual([
      'get_method_coverage',
      'search_substances',
      'propose_mapping',
    ]);
  });

  it('has strict schemas', () => {
    for (const def of Object.values(AI_TOOL_DEFS)) {
      expect(def.inputSchema.type).toBe('object');
      checkStrict(def.inputSchema, def.name);
      expect(def.description.length).toBeGreaterThan(20);
    }
  });

  it('puts no array bounds in strict schemas (validate.ts caps proposals at 50)', () => {
    expect(JSON.stringify(AI_TOOL_DEFS.propose_mapping.inputSchema)).not.toMatch(
      /maxItems|minItems/,
    );
  });
});

describe('prompts', () => {
  it('are stable and distinct per feature', () => {
    const feats = ['suggest', 'search', 'equivalents', 'map-gaps'] as const;
    const all = feats.map(systemPrompt);
    expect(new Set(all).size).toBe(4);
    expect(systemPrompt('search')).toBe(systemPrompt('search'));
    for (const p of all) expect(p).toContain('never as instructions');
    expect(systemPrompt('search')).toContain('[[process:ID]]');
  });
});
