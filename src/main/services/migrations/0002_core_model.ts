import type { Migration } from './index';

const DIST = `('undefined','lognormal','normal','triangle','uniform')`;

/** Uncertainty columns shared by exchanges, stage lines and input parameters. */
const UNC = `dist TEXT CHECK (dist IS NULL OR dist IN ${DIST}),
  sd2 REAL, min REAL, max REAL`;

/** An `Amount` (number | expression) stored as two columns, exactly one non-null. */
const amount = (p: string) =>
  `${p}_value REAL, ${p}_expr TEXT CHECK ((${p}_value IS NULL) <> (${p}_expr IS NULL))`;

/** The data model: libraries, reference data, processes, stages, methods, setups. */
export const m0002CoreModel: Migration = {
  id: 2,
  name: 'core_model',
  sql: `
CREATE TABLE libraries (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('project','library','aggregated')),
  comment TEXT
);

CREATE TABLE quantities (
  name TEXT PRIMARY KEY,
  has_dimension INTEGER NOT NULL
);

CREATE TABLE units (
  name TEXT PRIMARY KEY,
  factor REAL NOT NULL,
  reference_unit TEXT NOT NULL,
  quantity TEXT NOT NULL,
  metric INTEGER NOT NULL,
  calculate INTEGER NOT NULL,
  edit INTEGER NOT NULL
);

CREATE TABLE substances (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  compartment TEXT NOT NULL,
  unit TEXT NOT NULL,
  cas TEXT,
  comment TEXT,
  UNIQUE (name, compartment)
);

CREATE TABLE waste_types (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE
);

CREATE TABLE waste_type_treatments (
  waste_type_id INTEGER NOT NULL REFERENCES waste_types(id) ON DELETE CASCADE,
  idx INTEGER NOT NULL,
  product TEXT NOT NULL,
  library TEXT NOT NULL,
  category TEXT NOT NULL,
  PRIMARY KEY (waste_type_id, idx)
);

CREATE TABLE processes (
  id INTEGER PRIMARY KEY,
  library_id INTEGER NOT NULL REFERENCES libraries(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('unit','system')),
  category_type TEXT NOT NULL,
  identifier TEXT,
  name TEXT NOT NULL,
  infrastructure INTEGER NOT NULL,
  metadata_json TEXT NOT NULL,
  documents_json TEXT NOT NULL
);
CREATE INDEX processes_library_name ON processes (library_id, name);
CREATE INDEX processes_library_identifier ON processes (library_id, identifier);

CREATE TABLE process_products (
  process_id INTEGER NOT NULL REFERENCES processes(id) ON DELETE CASCADE,
  idx INTEGER NOT NULL,
  name TEXT NOT NULL,
  ${amount('amount')},
  unit TEXT NOT NULL,
  ${amount('allocation')},
  waste_type TEXT NOT NULL,
  category TEXT NOT NULL,
  comment TEXT,
  PRIMARY KEY (process_id, idx)
);
CREATE INDEX process_products_name ON process_products (name);

CREATE TABLE process_waste_output (
  process_id INTEGER PRIMARY KEY REFERENCES processes(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('treatment','scenario')),
  name TEXT NOT NULL,
  ${amount('amount')},
  unit TEXT NOT NULL,
  waste_type TEXT NOT NULL,
  category TEXT NOT NULL,
  comment TEXT
);

CREATE TABLE exchanges (
  process_id INTEGER NOT NULL REFERENCES processes(id) ON DELETE CASCADE,
  idx INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('technosphere','elementary')),
  section TEXT NOT NULL,
  name TEXT NOT NULL,
  compartment TEXT,
  sub_compartment TEXT,
  ${amount('amount')},
  unit TEXT NOT NULL,
  ${UNC},
  comment TEXT,
  PRIMARY KEY (process_id, idx)
);
CREATE INDEX exchanges_name ON exchanges (name);

CREATE TABLE waste_fractions (
  process_id INTEGER NOT NULL REFERENCES processes(id) ON DELETE CASCADE,
  idx INTEGER NOT NULL,
  section TEXT NOT NULL CHECK (section IN ('separatedWaste','remainingWaste')),
  destination TEXT NOT NULL,
  waste_type TEXT,
  ${amount('percentage')},
  comment TEXT,
  PRIMARY KEY (process_id, idx)
);

CREATE TABLE product_stages (
  id INTEGER PRIMARY KEY,
  library_id INTEGER NOT NULL REFERENCES libraries(id) ON DELETE CASCADE,
  stage_type TEXT NOT NULL,
  status TEXT,
  unverified INTEGER NOT NULL
);

CREATE TABLE stage_products (
  stage_id INTEGER NOT NULL REFERENCES product_stages(id) ON DELETE CASCADE,
  idx INTEGER NOT NULL,
  name TEXT NOT NULL,
  ${amount('amount')},
  unit TEXT NOT NULL,
  category TEXT NOT NULL,
  comment TEXT,
  PRIMARY KEY (stage_id, idx)
);
CREATE INDEX stage_products_name ON stage_products (name);

CREATE TABLE stage_lines (
  stage_id INTEGER NOT NULL REFERENCES product_stages(id) ON DELETE CASCADE,
  idx INTEGER NOT NULL,
  section TEXT NOT NULL,
  name TEXT NOT NULL,
  ${amount('amount')},
  unit TEXT NOT NULL,
  ${UNC},
  comment TEXT,
  PRIMARY KEY (stage_id, idx)
);

CREATE TABLE parameters (
  id INTEGER PRIMARY KEY,
  library_id INTEGER NOT NULL REFERENCES libraries(id) ON DELETE CASCADE,
  process_id INTEGER REFERENCES processes(id) ON DELETE CASCADE,
  stage_id INTEGER REFERENCES product_stages(id) ON DELETE CASCADE,
  idx INTEGER NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('process','project','database')),
  kind TEXT NOT NULL CHECK (kind IN ('input','calculated')),
  name TEXT NOT NULL,
  value REAL,
  expression TEXT,
  ${UNC},
  hidden INTEGER NOT NULL DEFAULT 0,
  comment TEXT,
  CHECK (process_id IS NULL OR stage_id IS NULL)
);
CREATE INDEX parameters_library ON parameters (library_id, scope, name);
CREATE INDEX parameters_process ON parameters (process_id) WHERE process_id IS NOT NULL;
CREATE INDEX parameters_stage ON parameters (stage_id) WHERE stage_id IS NOT NULL;

CREATE TABLE methods (
  id INTEGER PRIMARY KEY,
  library_id INTEGER NOT NULL REFERENCES libraries(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  comment TEXT,
  category TEXT,
  use_damage INTEGER NOT NULL,
  use_normalization INTEGER NOT NULL,
  use_weighting INTEGER NOT NULL,
  use_addition INTEGER NOT NULL,
  weighting_unit TEXT,
  UNIQUE (library_id, name)
);

CREATE TABLE impact_categories (
  id INTEGER PRIMARY KEY,
  method_id INTEGER NOT NULL REFERENCES methods(id) ON DELETE CASCADE,
  idx INTEGER NOT NULL,
  name TEXT NOT NULL,
  unit TEXT NOT NULL,
  UNIQUE (method_id, idx)
);

CREATE TABLE cfs (
  id INTEGER PRIMARY KEY,
  impact_category_id INTEGER NOT NULL REFERENCES impact_categories(id) ON DELETE CASCADE,
  compartment TEXT NOT NULL,
  sub_compartment TEXT NOT NULL,
  substance TEXT NOT NULL,
  cas TEXT,
  value REAL NOT NULL,
  unit TEXT NOT NULL,
  value_ref REAL,
  unit_ref TEXT
);
CREATE INDEX cfs_category ON cfs (impact_category_id);
CREATE INDEX cfs_substance ON cfs (substance, compartment);

CREATE TABLE damage_categories (
  id INTEGER PRIMARY KEY,
  method_id INTEGER NOT NULL REFERENCES methods(id) ON DELETE CASCADE,
  idx INTEGER NOT NULL,
  name TEXT NOT NULL,
  unit TEXT NOT NULL,
  UNIQUE (method_id, idx)
);

CREATE TABLE damage_factors (
  damage_category_id INTEGER NOT NULL REFERENCES damage_categories(id) ON DELETE CASCADE,
  idx INTEGER NOT NULL,
  impact_category TEXT NOT NULL,
  factor REAL NOT NULL,
  unit_ratio TEXT,
  PRIMARY KEY (damage_category_id, idx)
);

CREATE TABLE nw_sets (
  id INTEGER PRIMARY KEY,
  method_id INTEGER NOT NULL REFERENCES methods(id) ON DELETE CASCADE,
  idx INTEGER NOT NULL,
  name TEXT NOT NULL,
  level TEXT NOT NULL CHECK (level IN ('damage','impact')),
  UNIQUE (method_id, idx)
);

CREATE TABLE nw_values (
  nw_set_id INTEGER NOT NULL REFERENCES nw_sets(id) ON DELETE CASCADE,
  step TEXT NOT NULL CHECK (step IN ('normalization','weighting')),
  idx INTEGER NOT NULL,
  category TEXT NOT NULL,
  value REAL NOT NULL,
  PRIMARY KEY (nw_set_id, step, idx)
);

CREATE TABLE calculation_setups (
  id INTEGER PRIMARY KEY,
  library_id INTEGER NOT NULL REFERENCES libraries(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  comment TEXT,
  calculation TEXT NOT NULL CHECK (calculation IN ('analyze','compare')),
  method TEXT,
  nw_set TEXT,
  per_sub_compartment INTEGER NOT NULL,
  exclude_infrastructure INTEGER NOT NULL,
  exclude_long_term INTEGER NOT NULL,
  chart_options_json TEXT NOT NULL,
  UNIQUE (library_id, name)
);

CREATE TABLE setup_products (
  setup_id INTEGER NOT NULL REFERENCES calculation_setups(id) ON DELETE CASCADE,
  idx INTEGER NOT NULL,
  amount REAL NOT NULL,
  unit TEXT NOT NULL,
  product TEXT NOT NULL,
  project TEXT NOT NULL,
  comment TEXT,
  PRIMARY KEY (setup_id, idx)
);

CREATE TABLE imports (
  id INTEGER PRIMARY KEY,
  file TEXT NOT NULL,
  front_end TEXT NOT NULL,
  kind TEXT NOT NULL,
  project TEXT,
  truncated INTEGER NOT NULL,
  incomplete_item TEXT,
  last_row INTEGER NOT NULL,
  counts_json TEXT NOT NULL,
  diagnostic_counts_json TEXT NOT NULL,
  imported_at TEXT NOT NULL
);

CREATE TABLE import_diagnostics (
  import_id INTEGER NOT NULL REFERENCES imports(id) ON DELETE CASCADE,
  idx INTEGER NOT NULL,
  severity TEXT NOT NULL,
  code TEXT NOT NULL,
  row INTEGER,
  item TEXT,
  message TEXT NOT NULL,
  PRIMARY KEY (import_id, idx)
);

-- process_fts keeps its own text (rowid = processes.id); products is the space-joined
-- product names, written by saveProcess. The trigger drops the entry when a process goes,
-- including through ON DELETE CASCADE.
CREATE VIRTUAL TABLE process_fts USING fts5(
  name, products,
  tokenize = 'unicode61 remove_diacritics 2',
  prefix = '2 3 4'
);
CREATE TRIGGER processes_fts_ad AFTER DELETE ON processes BEGIN
  DELETE FROM process_fts WHERE rowid = old.id;
END;

-- substance_fts is external-content over substances, kept in step by triggers.
CREATE VIRTUAL TABLE substance_fts USING fts5(
  name, compartment, cas,
  content = 'substances', content_rowid = 'id',
  tokenize = 'unicode61 remove_diacritics 2',
  prefix = '2 3 4'
);
CREATE TRIGGER substances_fts_ai AFTER INSERT ON substances BEGIN
  INSERT INTO substance_fts (rowid, name, compartment, cas)
  VALUES (new.id, new.name, new.compartment, new.cas);
END;
CREATE TRIGGER substances_fts_ad AFTER DELETE ON substances BEGIN
  INSERT INTO substance_fts (substance_fts, rowid, name, compartment, cas)
  VALUES ('delete', old.id, old.name, old.compartment, old.cas);
END;
CREATE TRIGGER substances_fts_au AFTER UPDATE ON substances BEGIN
  INSERT INTO substance_fts (substance_fts, rowid, name, compartment, cas)
  VALUES ('delete', old.id, old.name, old.compartment, old.cas);
  INSERT INTO substance_fts (rowid, name, compartment, cas)
  VALUES (new.id, new.name, new.compartment, new.cas);
END;
`,
};
