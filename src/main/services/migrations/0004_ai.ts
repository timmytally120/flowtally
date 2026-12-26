import type { Migration } from './index';

/**
 * The assistant's audit log: one row per run and one per valid proposal, with the user's decision
 * and the rule it became. Ids are main-assigned UUIDs.
 */
export const m0004Ai: Migration = {
  id: 4,
  name: 'ai',
  sql: `
CREATE TABLE ai_runs (
  id TEXT PRIMARY KEY,
  feature TEXT NOT NULL CHECK (feature IN ('suggest','search','equivalents','map-gaps')),
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  prompt TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  status TEXT NOT NULL
    CHECK (status IN ('running','ok','error','cancelled','refused','limit')),
  iterations INTEGER NOT NULL DEFAULT 0,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cache_read_tokens INTEGER NOT NULL DEFAULT 0,
  cache_write_tokens INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL,
  error TEXT
);
CREATE INDEX ai_runs_started ON ai_runs (started_at);

CREATE TABLE ai_proposals (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES ai_runs (id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('mapping','equivalent')),
  source TEXT NOT NULL,
  target TEXT NOT NULL,
  factor REAL,
  condition TEXT CHECK (condition IN ('=','~')),
  confidence REAL,
  rationale TEXT,
  model TEXT NOT NULL,
  created_at TEXT NOT NULL,
  decision TEXT CHECK (decision IN ('accepted','rejected','overridden')),
  decided_at TEXT,
  decided_by TEXT,
  rule_id INTEGER REFERENCES flow_mappings (id) ON DELETE SET NULL
);
CREATE INDEX ai_proposals_run ON ai_proposals (run_id);
`,
};
