import type { AiFeature, AiToolDef } from './types';

export type ToolName =
  | 'search_processes'
  | 'search_substances'
  | 'get_process'
  | 'get_method_coverage'
  | 'propose_mapping';

/**
 * Strict-tool-use schemas: every property is required and objects are closed, so an optional
 * value is a nullable one.
 */
export const AI_TOOL_DEFS: Record<ToolName, AiToolDef> = {
  search_processes: {
    name: 'search_processes',
    description:
      'Search the processes in the loaded libraries by words in their name or product. Returns up to 20 hits with id, library, name and products. Use short, specific queries and try synonyms if nothing comes back.',
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string', description: 'Words to look for.' } },
      required: ['query'],
      additionalProperties: false,
    },
  },
  search_substances: {
    name: 'search_substances',
    description:
      'Search elementary flows (substances) by name, synonym or CAS number. Returns up to 20 hits with list, name, context, unit and uuid where known. Copy a hit exactly when you propose it as a target.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Substance name, synonym or CAS number.' },
        within: {
          type: 'string',
          enum: ['all', 'method'],
          description:
            "'method' = only flows the method under review characterises; for mapping always use 'method' to find targets. 'all' = every stored flow.",
        },
      },
      required: ['query', 'within'],
      additionalProperties: false,
    },
  },
  get_process: {
    name: 'get_process',
    description:
      'Read one process by id: its category, geography, products, largest inputs, number of elementary flows and the start of its comment.',
    inputSchema: {
      type: 'object',
      properties: { process_id: { type: 'integer', description: 'An id from a search result.' } },
      required: ['process_id'],
      additionalProperties: false,
    },
  },
  get_method_coverage: {
    name: 'get_method_coverage',
    description:
      'List the flows used by the stored inventories that the method under review does not yet characterise (at most 50, most used first), with how many flows are covered. The method and library come from the task.',
    inputSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
  },
  propose_mapping: {
    name: 'propose_mapping',
    description:
      'Propose flow mappings for the user to review; nothing is applied. Each proposal names a source flow by its key and a target copied from a search result. Returns one result per proposal; fix and resend the rejected ones.',
    inputSchema: {
      type: 'object',
      properties: {
        proposals: {
          type: 'array',
          // At most 50 (checked by validate.ts: strict schemas take no array bounds).
          items: {
            type: 'object',
            properties: {
              source_key: { type: 'string', description: 'The key of the flow to map.' },
              target: {
                type: 'object',
                properties: {
                  list: { type: ['string', 'null'] },
                  name: { type: 'string' },
                  context: { type: 'string' },
                  unit: { type: 'string' },
                  uuid: { type: ['string', 'null'] },
                },
                required: ['list', 'name', 'context', 'unit', 'uuid'],
                additionalProperties: false,
              },
              factor: {
                type: ['number', 'null'],
                description:
                  'Multiply source amounts by this to get target units; null when the units are equal.',
              },
              condition: {
                type: 'string',
                enum: ['=', '~'],
                description: "'=' same substance, '~' a deliberate proxy.",
              },
              confidence: { type: 'number', description: 'From 0 to 1.' },
              rationale: { type: 'string', description: 'At most two sentences.' },
            },
            required: ['source_key', 'target', 'factor', 'condition', 'confidence', 'rationale'],
            additionalProperties: false,
          },
        },
      },
      required: ['proposals'],
      additionalProperties: false,
    },
  },
};

const ORDER: Record<AiFeature, readonly ToolName[]> = {
  suggest: ['search_substances', 'propose_mapping'],
  search: ['search_processes', 'search_substances', 'get_process'],
  equivalents: ['search_processes', 'get_process'],
  'map-gaps': ['get_method_coverage', 'search_substances', 'propose_mapping'],
};

/** The tools a feature may use, in a fixed order (stable for prompt caching). */
export function toolsFor(feature: AiFeature): readonly AiToolDef[] {
  return ORDER[feature].map((n) => AI_TOOL_DEFS[n]);
}
