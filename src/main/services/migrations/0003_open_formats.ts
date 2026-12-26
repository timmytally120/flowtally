import type { Migration } from './index';

/**
 * Open formats and flow mapping: elementary-flow master data with full-text search,
 * the mapping rules store (the FEDEFL 14 columns plus flowtally's fields), catalog downloads,
 * and flow references on exchanges and CFs.
 */
export const m0003OpenFormats: Migration = {
  id: 3,
  name: 'open_formats',
  sql: `
CREATE TABLE flows (
  id INTEGER PRIMARY KEY,
  uuid TEXT NOT NULL UNIQUE,
  list TEXT,
  name TEXT NOT NULL,
  compartment TEXT,
  sub_compartment TEXT NOT NULL,
  context TEXT NOT NULL,
  ref_unit TEXT NOT NULL,
  cas TEXT,
  formula TEXT,
  synonyms TEXT NOT NULL DEFAULT ''
);
CREATE INDEX flows_name ON flows (name COLLATE NOCASE, compartment);
CREATE INDEX flows_cas ON flows (cas) WHERE cas IS NOT NULL;

-- flow_fts is external-content over flows; synonyms are stored ' | '-joined.
CREATE VIRTUAL TABLE flow_fts USING fts5(
  name, synonyms, cas, context,
  content = 'flows', content_rowid = 'id',
  tokenize = 'unicode61 remove_diacritics 2',
  prefix = '2 3 4'
);
CREATE TRIGGER flows_fts_ai AFTER INSERT ON flows BEGIN
  INSERT INTO flow_fts (rowid, name, synonyms, cas, context)
  VALUES (new.id, new.name, new.synonyms, new.cas, new.context);
END;
CREATE TRIGGER flows_fts_ad AFTER DELETE ON flows BEGIN
  INSERT INTO flow_fts (flow_fts, rowid, name, synonyms, cas, context)
  VALUES ('delete', old.id, old.name, old.synonyms, old.cas, old.context);
END;
CREATE TRIGGER flows_fts_au AFTER UPDATE ON flows BEGIN
  INSERT INTO flow_fts (flow_fts, rowid, name, synonyms, cas, context)
  VALUES ('delete', old.id, old.name, old.synonyms, old.cas, old.context);
  INSERT INTO flow_fts (rowid, name, synonyms, cas, context)
  VALUES (new.id, new.name, new.synonyms, new.cas, new.context);
END;

CREATE TABLE flow_mappings (
  id INTEGER PRIMARY KEY,
  source_list_name TEXT NOT NULL,
  source_flow_name TEXT NOT NULL,
  source_flow_uuid TEXT,
  source_flow_context TEXT NOT NULL DEFAULT '',
  source_unit TEXT,
  match_condition TEXT NOT NULL DEFAULT '=' CHECK (match_condition IN ('=','>','<','~')),
  conversion_factor REAL NOT NULL DEFAULT 1,
  target_flow_name TEXT NOT NULL,
  target_flow_uuid TEXT,
  target_flow_context TEXT NOT NULL DEFAULT '',
  target_unit TEXT,
  mapper TEXT,
  verifier TEXT,
  last_updated TEXT,
  target_list_name TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('proposed','accepted','rejected')),
  origin TEXT NOT NULL,
  confidence REAL,
  rationale TEXT,
  model TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
-- One rule per (source flow, target flow) pair; names and contexts compare case-insensitively.
CREATE UNIQUE INDEX flow_mappings_pair ON flow_mappings (
  source_list_name, IFNULL(source_flow_uuid, ''), lower(source_flow_name), lower(source_flow_context),
  target_list_name, IFNULL(target_flow_uuid, ''), lower(target_flow_name), lower(target_flow_context)
);
CREATE INDEX flow_mappings_source_uuid ON flow_mappings (source_flow_uuid)
  WHERE source_flow_uuid IS NOT NULL;
CREATE INDEX flow_mappings_source_name ON flow_mappings (source_list_name, lower(source_flow_name));
CREATE INDEX flow_mappings_target_uuid ON flow_mappings (target_flow_uuid)
  WHERE target_flow_uuid IS NOT NULL;

CREATE TABLE downloads (
  catalog_id TEXT NOT NULL,
  file TEXT NOT NULL,
  url TEXT NOT NULL,
  path TEXT,
  bytes INTEGER NOT NULL DEFAULT 0,
  total_bytes INTEGER,
  sha256 TEXT,
  etag TEXT,
  status TEXT NOT NULL CHECK (status IN ('pending','downloading','paused','complete','failed','cancelled')),
  error TEXT,
  licence_url TEXT,
  licence_accepted_at TEXT,
  started_at TEXT,
  completed_at TEXT,
  PRIMARY KEY (catalog_id, file)
);

ALTER TABLE exchanges ADD COLUMN flow_uuid TEXT;
ALTER TABLE exchanges ADD COLUMN flow_context TEXT;
ALTER TABLE exchanges ADD COLUMN provider TEXT;
CREATE INDEX exchanges_flow_uuid ON exchanges (flow_uuid) WHERE flow_uuid IS NOT NULL;

ALTER TABLE cfs ADD COLUMN flow_uuid TEXT;
ALTER TABLE cfs ADD COLUMN flow_context TEXT;
ALTER TABLE cfs ADD COLUMN location TEXT;
CREATE INDEX cfs_flow_uuid ON cfs (flow_uuid) WHERE flow_uuid IS NOT NULL;

ALTER TABLE methods ADD COLUMN version TEXT;

ALTER TABLE imports ADD COLUMN format TEXT;
ALTER TABLE imports ADD COLUMN library_id INTEGER REFERENCES libraries(id) ON DELETE SET NULL;
ALTER TABLE imports ADD COLUMN details_json TEXT;
`,
};
