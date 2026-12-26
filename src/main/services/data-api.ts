/**
 * The logic behind the data IPC channels (Electron-free, so it can be unit-tested). Every function
 * validates its request, checks that writes go to a project library, records an undo entry and
 * announces the change. The handlers in `ipc/handlers/data.ts` only wire these to channels.
 */
import type Database from 'better-sqlite3';
import {
  type CalculationSetup,
  type CharacterizationFactor,
  COMPARTMENTS,
  type Compartment,
  normalizeSubCompartment,
  PROJECT_PAGES,
  type ProjectPageKind,
  type Parameter,
  type Process,
  type ProcessKind,
  type ProductStage,
  type StageType,
  type TakenName,
  providedNames,
  providedStageNames,
  firstParameterSetProblem,
  readParameterSets,
} from '../../core/model';
import type {
  CategoryCount,
  ChangeRef,
  Copied,
  Dependents,
  EditChanged,
  ExplorerSearch,
  LibraryInfo,
  MethodFactorInput,
  MethodFactors,
  MethodInfo,
  MethodSummary,
  Page,
  GoalScopeDoc,
  InterpretationDoc,
  DatabaseParametersDoc,
  ParametersDoc,
  ProcessDoc,
  ProcessQuery,
  ProcessSummary,
  ProductFilter,
  ProductRef,
  ProductRefKind,
  ProjectLibrariesDoc,
  ResolveResult,
  SetupDoc,
  SetupSummary,
  StageDoc,
  StageQuery,
  StageSummary,
  SubstanceSummary,
  TakenNamesRequest,
  UnitInfo,
  StoredParameterDto,
} from '../../shared/dto';
import type { EditHistory, EditSnapshot } from './edit-history';
import {
  copyMethod,
  listWasteTypes,
  copyParameterNote,
  copyProcess,
  copyStage,
  deleteFactor,
  deleteMethod,
  getFactor,
  getMethodLibraryId,
  impactCategoryId,
  insertFactor,
  loadMethod,
  loadUnitTable,
  updateFactor,
  countStageSummaries,
  createSetup,
  deleteProcess,
  deleteSetup,
  deleteStage,
  getMethodFactors,
  goalScopeDoc,
  itemDependents,
  interpretationDoc,
  loadProjectTexts,
  replaceProjectTexts,
  replaceProjectLibraries,
  projectLibrariesDoc,
  loadProjectLibraries,
  libraryRowById,
  linkOrderOf,
  providersByName,
  refuseIfUsed,
  refuseTakenNames,
  takenNames,
  getMethodInfo,
  getProcessLibraryId,
  getSetupLibraryId,
  getStageLibraryId,
  listLibraries,
  listMethods,
  listProcessSummaries,
  listSetups,
  listStageSummaries,
  listUnits,
  loadCalculationSetup,
  loadDatabaseParameters,
  loadParameters,
  loadProcess,
  loadProductStage,
  parametersDoc,
  processCategories,
  processDoc,
  replaceDatabaseParameters,
  replaceLibraryParameters,
  replaceProcess,
  replaceSetup,
  replaceStage,
  saveProcess,
  saveProductStage,
  resolveNames,
  searchProducts,
  searchSubstances,
  setupDoc,
  stageDoc,
  storedParameters,
} from './repositories';

export interface DataContext {
  readonly db: Database.Database;
  readonly history: EditHistory;
  /** Announces a recorded change (`edit:changed`). */
  readonly changed: (payload: EditChanged) => void;
}

const READ_ONLY = 'This library is read-only. Copy the process to a project to edit it.';
const MAX_TEXT = 500;
const MAX_LIMIT = 1000;

// ---- Validation ---------------------------------------------------------------------------------

function fail(message: string): never {
  throw new Error(message);
}

export function checkId(v: unknown, what = 'id'): number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v <= 0) {
    fail(`Invalid ${what}: expected a positive whole number`);
  }
  return v;
}

function checkText(v: unknown, what = 'text'): string {
  if (typeof v !== 'string') fail(`Invalid ${what}: expected text`);
  if (v.length > MAX_TEXT) fail(`The ${what} is too long (at most ${MAX_TEXT} characters)`);
  return v;
}

function checkLimit(v: unknown, def: number, max = MAX_LIMIT): number {
  if (v === undefined) return def;
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 1) fail('Invalid limit');
  return Math.min(Math.floor(v), max);
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function arraysOf(o: Record<string, unknown>, keys: string[], what: string): void {
  for (const k of keys) if (!Array.isArray(o[k])) fail(`Invalid ${what}: "${k}" must be a list`);
}

function checkProcess(v: unknown): Process {
  if (!isObject(v)) return fail('Invalid process');
  if (typeof v.name !== 'string' || v.name.trim() === '') fail('A process needs a name');
  if (v.kind !== 'unit' && v.kind !== 'system') fail('Invalid process kind');
  if (typeof v.categoryType !== 'string') fail('Invalid process category type');
  arraysOf(
    v,
    ['products', 'technosphere', 'elementary', 'wasteFractions', 'parameters'],
    'process',
  );
  return v as unknown as Process;
}

function checkStage(v: unknown): ProductStage {
  if (!isObject(v)) return fail('Invalid product stage');
  if (typeof v.stageType !== 'string') fail('Invalid stage type');
  arraysOf(v, ['products', 'lines', 'parameters'], 'product stage');
  const first = (v.products as unknown[])[0];
  if (!isObject(first) || typeof first.name !== 'string' || first.name.trim() === '') {
    fail('A product stage needs a first product with a name');
  }
  return v as unknown as ProductStage;
}

function checkSetup(v: unknown): CalculationSetup {
  if (!isObject(v)) return fail('Invalid calculation setup');
  if (typeof v.name !== 'string' || v.name.trim() === '') fail('A setup needs a name');
  if (v.calculation !== 'analyze' && v.calculation !== 'compare') {
    fail('Invalid calculation type');
  }
  arraysOf(v, ['products'], 'setup');
  const m = v.method;
  if (m !== undefined) {
    const text = (x: unknown) => x === undefined || (typeof x === 'string' && x !== '');
    if (!isObject(m) || typeof m.method !== 'string' || m.method === '') fail('Invalid method');
    if (!text(m.nwSet)) fail('Invalid NW set');
    if (!text(m.library)) fail('Invalid method library');
  }
  if (v.parameterSets !== undefined) {
    const problem = firstParameterSetProblem(readParameterSets(v.parameterSets));
    if (problem) fail(problem);
  }
  return v as unknown as CalculationSetup;
}

function checkParameters(v: unknown): Parameter[] {
  if (!Array.isArray(v)) return fail('Invalid parameters: expected a list');
  for (const p of v as unknown[]) {
    if (!isObject(p) || typeof p.name !== 'string' || p.name.trim() === '') {
      fail('Every parameter needs a name');
    }
    if (p.kind !== 'input' && p.kind !== 'calculated') fail('Invalid parameter kind');
    if (p.scope !== 'project' && p.scope !== 'database' && p.scope !== 'process') {
      fail('Invalid parameter scope');
    }
  }
  return v as Parameter[];
}

function requireEditable(db: Database.Database, libraryId: number): void {
  const r = db.prepare('SELECT kind FROM libraries WHERE id = ?').get(libraryId) as
    { kind: string } | undefined;
  if (!r) fail(`No library with id ${libraryId}`);
  if (r.kind !== 'project') fail(READ_ONLY);
}

// ---- Recording ----------------------------------------------------------------------------------

function commit(
  ctx: DataContext,
  label: string,
  before: EditSnapshot,
  after: EditSnapshot,
  ref: ChangeRef,
): void {
  ctx.history.record({ label, before, after });
  ctx.changed({ state: ctx.history.state(), changed: [ref] });
}

// ---- Libraries and reference data ---------------------------------------------------------------

export const libraryList = (db: Database.Database): LibraryInfo[] => listLibraries(db);
export const wasteTypeList = (db: Database.Database): string[] => listWasteTypes(db);

export const unitList = (db: Database.Database): UnitInfo[] => listUnits(db);

// ---- Processes ----------------------------------------------------------------------------------

const KINDS: readonly ProcessKind[] = ['unit', 'system'];

export function processList(db: Database.Database, q: ProcessQuery): Page<ProcessSummary> {
  if (typeof q !== 'object' || q === null) fail('Invalid query');
  if (q.kind !== undefined && !KINDS.includes(q.kind)) fail('Invalid process kind');
  return listProcessSummaries(db, {
    ...(q.libraryId !== undefined && { libraryId: checkId(q.libraryId, 'library id') }),
    ...(q.categoryType !== undefined && { categoryType: checkText(q.categoryType) }),
    ...(q.kind !== undefined && { kind: q.kind }),
    ...(q.category !== undefined && { category: checkText(q.category) }),
    ...(q.text !== undefined && { text: checkText(q.text) }),
    ...(q.offset !== undefined && { offset: Math.max(0, Math.floor(Number(q.offset)) || 0) }),
    ...(q.limit !== undefined && { limit: checkLimit(q.limit, 200) }),
  });
}

export function processCategoryList(db: Database.Database, libraryId: number): CategoryCount[] {
  return processCategories(db, checkId(libraryId, 'library id'));
}

const OBJECT_TABLES = {
  process: 'processes',
  stage: 'product_stages',
  setup: 'calculation_setups',
} as const;

/** Which of `refs` still exist, in order (drafts of replaced objects are dropped). */
export function objectsExist(db: Database.Database, refs: unknown): boolean[] {
  if (!Array.isArray(refs)) fail('Invalid refs: expected a list');
  if (refs.length > MAX_LIMIT) fail(`Too many refs (at most ${MAX_LIMIT})`);
  return refs.map((r: unknown) => {
    if (!isObject(r) || typeof r.kind !== 'string' || !Object.hasOwn(OBJECT_TABLES, r.kind)) {
      fail('Invalid ref: expected a process, stage or setup');
    }
    const table = OBJECT_TABLES[r.kind as keyof typeof OBJECT_TABLES];
    return db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(checkId(r.id)) !== undefined;
  });
}

export function processGet(db: Database.Database, id: number): ProcessDoc {
  return processDoc(db, checkId(id));
}

const processSnap = (db: Database.Database, id: number, libraryId: number): EditSnapshot => ({
  kind: 'process',
  id,
  libraryId,
  value: loadProcess(db, id),
});

export function processSave(ctx: DataContext, id: number, process: Process): ProcessDoc {
  checkId(id);
  const p = checkProcess(process);
  const libraryId = getProcessLibraryId(ctx.db, id);
  if (libraryId === undefined) fail(`No process with id ${id}`);
  requireEditable(ctx.db, libraryId);
  refuseTakenNames(ctx.db, libraryId, providedNames(p), { kind: 'process', id });
  const before = processSnap(ctx.db, id, libraryId);
  replaceProcess(ctx.db, id, p);
  commit(ctx, `Edit process "${p.name}"`, before, processSnap(ctx.db, id, libraryId), {
    kind: 'process',
    id,
    libraryId,
  });
  return processDoc(ctx.db, id);
}

export function processCreate(ctx: DataContext, libraryId: number, process: Process): ProcessDoc {
  checkId(libraryId, 'library id');
  const p = checkProcess(process);
  requireEditable(ctx.db, libraryId);
  refuseTakenNames(ctx.db, libraryId, providedNames(p));
  const id = saveProcess(ctx.db, libraryId, p);
  commit(
    ctx,
    `Create process "${p.name}"`,
    { kind: 'process', id, libraryId },
    processSnap(ctx.db, id, libraryId),
    { kind: 'process', id, libraryId },
  );
  return processDoc(ctx.db, id);
}

export function processCopy(ctx: DataContext, id: number, toLibraryId: number): Copied<ProcessDoc> {
  checkId(id);
  checkId(toLibraryId, 'library id');
  const from = getProcessLibraryId(ctx.db, id);
  if (from === undefined) return fail(`No process with id ${id}`);
  requireEditable(ctx.db, toLibraryId);
  const newId = copyProcess(ctx.db, id, toLibraryId);
  const after = processSnap(ctx.db, newId, toLibraryId);
  commit(
    ctx,
    `Copy process "${(after.value as Process).name}"`,
    { kind: 'process', id: newId, libraryId: toLibraryId },
    after,
    { kind: 'process', id: newId, libraryId: toLibraryId },
  );
  const note = copyParameterNote(ctx.db, after.value as Process, from, toLibraryId);
  return { ...processDoc(ctx.db, newId), ...(note !== undefined && { note }) };
}

/** What uses the process. */
export function processDependents(db: Database.Database, id: number): Dependents {
  return itemDependents(db, 'process', checkId(id));
}

/** Refused while another process or a product stage links to it. */
export function processDelete(ctx: DataContext, id: number): void {
  checkId(id);
  const libraryId = getProcessLibraryId(ctx.db, id);
  if (libraryId === undefined) fail(`No process with id ${id}`);
  requireEditable(ctx.db, libraryId);
  const before = processSnap(ctx.db, id, libraryId);
  ctx.db.transaction(() => {
    refuseIfUsed((before.value as Process).name, itemDependents(ctx.db, 'process', id));
    deleteProcess(ctx.db, id);
  })();
  commit(
    ctx,
    `Delete process "${(before.value as Process).name}"`,
    before,
    { kind: 'process', id, libraryId },
    { kind: 'process', id, libraryId, deleted: true },
  );
}

// ---- Product stages -----------------------------------------------------------------------------

export function stageList(db: Database.Database, q: StageQuery): StageSummary[] {
  if (typeof q !== 'object' || q === null) fail('Invalid query');
  return listStageSummaries(db, {
    ...(q.libraryId !== undefined && { libraryId: checkId(q.libraryId, 'library id') }),
    ...(q.stageType !== undefined && {
      stageType: checkText(q.stageType) as NonNullable<StageQuery['stageType']>,
    }),
    ...(q.text !== undefined && { text: checkText(q.text) }),
  });
}

export function stageGet(db: Database.Database, id: number): StageDoc {
  return stageDoc(db, checkId(id));
}

const stageSnap = (db: Database.Database, id: number, libraryId: number): EditSnapshot => ({
  kind: 'stage',
  id,
  libraryId,
  value: loadProductStage(db, id),
});

const stageName = (s: ProductStage): string => s.products[0]?.name ?? '';

export function stageSave(ctx: DataContext, id: number, stage: ProductStage): StageDoc {
  checkId(id);
  const s = checkStage(stage);
  const libraryId = getStageLibraryId(ctx.db, id);
  if (libraryId === undefined) fail(`No product stage with id ${id}`);
  requireEditable(ctx.db, libraryId);
  refuseTakenNames(ctx.db, libraryId, providedStageNames(s), { kind: 'stage', id });
  const before = stageSnap(ctx.db, id, libraryId);
  replaceStage(ctx.db, id, s);
  commit(ctx, `Edit product stage "${stageName(s)}"`, before, stageSnap(ctx.db, id, libraryId), {
    kind: 'stage',
    id,
    libraryId,
  });
  return stageDoc(ctx.db, id);
}

export function stageCreate(ctx: DataContext, libraryId: number, stage: ProductStage): StageDoc {
  checkId(libraryId, 'library id');
  const s = checkStage(stage);
  requireEditable(ctx.db, libraryId);
  refuseTakenNames(ctx.db, libraryId, providedStageNames(s));
  const id = saveProductStage(ctx.db, libraryId, s);
  commit(
    ctx,
    `Create product stage "${stageName(s)}"`,
    { kind: 'stage', id, libraryId },
    stageSnap(ctx.db, id, libraryId),
    { kind: 'stage', id, libraryId },
  );
  return stageDoc(ctx.db, id);
}

/** Copies a product stage into a project, under a product name that is free there. */
export function stageCopy(ctx: DataContext, id: number, toLibraryId: number): Copied<StageDoc> {
  checkId(id);
  checkId(toLibraryId, 'library id');
  const from = getStageLibraryId(ctx.db, id);
  if (from === undefined) return fail(`No product stage with id ${id}`);
  requireEditable(ctx.db, toLibraryId);
  const newId = copyStage(ctx.db, id, toLibraryId);
  const after = stageSnap(ctx.db, newId, toLibraryId);
  commit(
    ctx,
    `Copy product stage "${stageName(after.value as ProductStage)}"`,
    { kind: 'stage', id: newId, libraryId: toLibraryId },
    after,
    { kind: 'stage', id: newId, libraryId: toLibraryId },
  );
  const note = copyParameterNote(ctx.db, after.value as ProductStage, from, toLibraryId);
  return { ...stageDoc(ctx.db, newId), ...(note !== undefined && { note }) };
}

/** Which product names the project already uses: the editors' check while typing. */
export function namesTaken(db: Database.Database, req: TakenNamesRequest): TakenName[] {
  if (!isObject(req) || !Array.isArray(req.names) || req.names.length > MAX_LIMIT) {
    return fail('Invalid request');
  }
  const names = req.names.map((n) => {
    if (typeof n !== 'string') fail('Invalid name');
    return n;
  });
  const { item } = req;
  if (item && item.kind !== 'process' && item.kind !== 'stage') fail('Invalid item');
  return takenNames(
    db,
    checkId(req.libraryId, 'library id'),
    names,
    item && { kind: item.kind, id: checkId(item.id) },
  );
}

/** What uses the product stage. */
export function stageDependents(db: Database.Database, id: number): Dependents {
  return itemDependents(db, 'stage', checkId(id));
}

/** Refused while a process or another product stage links to it. */
export function stageDelete(ctx: DataContext, id: number): void {
  checkId(id);
  const libraryId = getStageLibraryId(ctx.db, id);
  if (libraryId === undefined) fail(`No product stage with id ${id}`);
  requireEditable(ctx.db, libraryId);
  const before = stageSnap(ctx.db, id, libraryId);
  ctx.db.transaction(() => {
    refuseIfUsed(stageName(before.value as ProductStage), itemDependents(ctx.db, 'stage', id));
    deleteStage(ctx.db, id);
  })();
  commit(
    ctx,
    `Delete product stage "${stageName(before.value as ProductStage)}"`,
    before,
    { kind: 'stage', id, libraryId },
    { kind: 'stage', id, libraryId, deleted: true },
  );
}

// ---- Methods ------------------------------------------------------------------------------------

export function methodList(db: Database.Database): MethodSummary[] {
  return listMethods(db);
}

export function methodGet(db: Database.Database, id: number): MethodInfo {
  return getMethodInfo(db, checkId(id));
}

/** The characterisation factors of one impact category (read-only view). */
export function methodFactors(
  db: Database.Database,
  req: { id: number; impactCategory: string },
): MethodFactors {
  if (typeof req !== 'object' || req === null) fail('Invalid request');
  return getMethodFactors(db, checkId(req.id), checkText(req.impactCategory, 'impact category'));
}

// ---- Project methods: copy, delete, edit factors -----------------------------------

const methodSnap = (db: Database.Database, id: number, libraryId: number): EditSnapshot => ({
  kind: 'method',
  id,
  libraryId,
  value: loadMethod(db, id),
});

/** The method's library, refused unless it is a project (library methods are copied first). */
function editableMethodLibrary(db: Database.Database, id: number): number {
  const libraryId = getMethodLibraryId(db, checkId(id));
  if (libraryId === undefined) fail(`No method with id ${id}`);
  const r = db.prepare('SELECT kind FROM libraries WHERE id = ?').get(libraryId) as
    { kind: string } | undefined;
  if (r?.kind !== 'project') {
    fail('This method is in a read-only library. Copy it to a project to edit it.');
  }
  return libraryId;
}

/**
 * Copies a method into a project under a name no method in the database has: a
 * setup naming a method without its library stops when the name is in several libraries.
 */
export function methodCopy(
  ctx: DataContext,
  id: number,
  toLibraryId: number,
  name: string,
): MethodInfo {
  checkId(id);
  checkId(toLibraryId, 'library id');
  const n = checkText(name, 'method name').trim();
  if (n === '') fail('A method needs a name');
  if (getMethodLibraryId(ctx.db, id) === undefined) fail(`No method with id ${id}`);
  requireEditable(ctx.db, toLibraryId);
  if (ctx.db.prepare('SELECT 1 FROM methods WHERE name = ?').get(n) !== undefined) {
    fail(`A method named "${n}" already exists. Choose another name.`);
  }
  const newId = copyMethod(ctx.db, id, toLibraryId, n, loadUnitTable(ctx.db));
  commit(
    ctx,
    `Copy method "${n}"`,
    { kind: 'method', id: newId, libraryId: toLibraryId },
    methodSnap(ctx.db, newId, toLibraryId),
    { kind: 'method', id: newId, libraryId: toLibraryId },
  );
  return getMethodInfo(ctx.db, newId);
}

/** Deletes a project method; setups that name it then stop with `missing-method`. */
export function methodDelete(ctx: DataContext, id: number): void {
  const libraryId = editableMethodLibrary(ctx.db, id);
  const before = methodSnap(ctx.db, id, libraryId);
  deleteMethod(ctx.db, id);
  commit(
    ctx,
    `Delete method "${(before.value as { name: string }).name}"`,
    before,
    { kind: 'method', id, libraryId },
    { kind: 'method', id, libraryId, deleted: true },
  );
}

const norm = (s: string): string => s.trim().toLowerCase();

function checkFactor(db: Database.Database, v: unknown): CharacterizationFactor {
  if (!isObject(v)) return fail('Invalid factor');
  if (typeof v.compartment !== 'string' || !COMPARTMENTS.includes(v.compartment as Compartment)) {
    fail('Choose a compartment');
  }
  if (v.subCompartment !== undefined && typeof v.subCompartment !== 'string') {
    fail('Invalid sub-compartment');
  }
  const substance = checkText(v.substance, 'substance').trim();
  if (substance === '') fail('A factor needs a substance');
  if (typeof v.value !== 'number' || !Number.isFinite(v.value)) fail('The factor must be a number');
  const unit = checkText(v.unit, 'unit');
  if (!loadUnitTable(db).has(unit)) fail(`Unknown unit "${unit}": choose one from the Units table`);
  const opt = (k: 'cas' | 'location'): string | undefined => {
    const x = v[k];
    if (x === undefined || x === null) return undefined;
    const t = checkText(x, k).trim();
    return t === '' ? undefined : t;
  };
  const cas = opt('cas');
  const location = opt('location');
  return {
    compartment: v.compartment as Compartment,
    subCompartment: normalizeSubCompartment(v.subCompartment),
    substance,
    ...(cas !== undefined && { cas }),
    value: v.value,
    unit,
    ...(location !== undefined && { location }),
  };
}

/**
 * Refuses a second row for the same compartment, sub-compartment, substance and location: the
 * engine would use only the first (lcia/compile.ts, trimmed and case-insensitive).
 */
function refuseDuplicate(
  db: Database.Database,
  icId: number,
  f: CharacterizationFactor,
  except: number | undefined,
): void {
  const rows = db
    .prepare(
      `SELECT id, sub_compartment, substance, location FROM cfs
       WHERE impact_category_id = ? AND compartment = ?`,
    )
    .all(icId, f.compartment) as {
    id: number;
    sub_compartment: string;
    substance: string;
    location: string | null;
  }[];
  const clash = rows.find(
    (r) =>
      r.id !== except &&
      norm(r.substance) === norm(f.substance) &&
      norm(r.sub_compartment) === norm(f.subCompartment) &&
      norm(r.location ?? '') === norm(f.location ?? ''),
  );
  if (clash) {
    fail(
      `This impact category already has a factor for "${f.substance}" (${f.compartment}, ${f.subCompartment})`,
    );
  }
}

function factorTarget(
  db: Database.Database,
  id: number,
  impactCategory: string,
): { libraryId: number; icId: number; category: string } {
  const libraryId = editableMethodLibrary(db, id);
  const category = checkText(impactCategory, 'impact category');
  const icId = impactCategoryId(db, id, category);
  if (icId === undefined) fail(`The method has no impact category "${category}"`);
  return { libraryId, icId, category };
}

function factorOfMethod(db: Database.Database, id: number, category: string, factorId: number) {
  const row = getFactor(db, checkId(factorId, 'factor id'));
  if (!row || row.methodId !== id || row.impactCategory !== category) {
    fail('The factor no longer exists');
  }
  return row;
}

/** Adds a factor, or with `factorId` replaces that one (keeping its place); one undo step. */
export function methodFactorSave(
  ctx: DataContext,
  id: number,
  impactCategory: string,
  factor: MethodFactorInput,
  factorId?: number,
): MethodFactors {
  const { libraryId, icId, category } = factorTarget(ctx.db, id, impactCategory);
  const f = checkFactor(ctx.db, factor);
  const old = factorId === undefined ? undefined : factorOfMethod(ctx.db, id, category, factorId);
  refuseDuplicate(ctx.db, icId, f, old?.id);
  // An open-format flow link stays only while it still names the same substance in place.
  const keep =
    old?.factor.flow !== undefined &&
    old.factor.substance === f.substance &&
    old.factor.compartment === f.compartment;
  const value: CharacterizationFactor = keep ? { ...f, flow: old.factor.flow } : f;
  const units = loadUnitTable(ctx.db);
  const rowId = ctx.db.transaction(() => {
    if (old) {
      updateFactor(ctx.db, old.id, value, units);
      return old.id;
    }
    return insertFactor(ctx.db, icId, value, units);
  })();
  const snap = (v?: CharacterizationFactor): EditSnapshot => ({
    kind: 'method-factor',
    id,
    libraryId,
    impactCategory: category,
    factorId: rowId,
    ...(v !== undefined && { value: v }),
  });
  commit(
    ctx,
    `${old ? 'Edit' : 'Add'} factor "${f.substance}" in "${category}"`,
    snap(old?.factor),
    snap(getFactor(ctx.db, rowId)!.factor),
    { kind: 'method', id, libraryId },
  );
  return getMethodFactors(ctx.db, id, category);
}

export function methodFactorDelete(
  ctx: DataContext,
  id: number,
  impactCategory: string,
  factorId: number,
): MethodFactors {
  const { libraryId, category } = factorTarget(ctx.db, id, impactCategory);
  const old = factorOfMethod(ctx.db, id, category, factorId);
  deleteFactor(ctx.db, old.id);
  const snap = (v?: CharacterizationFactor): EditSnapshot => ({
    kind: 'method-factor',
    id,
    libraryId,
    impactCategory: category,
    factorId: old.id,
    ...(v !== undefined && { value: v }),
  });
  commit(
    ctx,
    `Delete factor "${old.factor.substance}" in "${category}"`,
    snap(old.factor),
    snap(),
    { kind: 'method', id, libraryId },
  );
  return getMethodFactors(ctx.db, id, category);
}

// ---- Setups -------------------------------------------------------------------------------------

export function setupList(db: Database.Database, libraryId?: number): SetupSummary[] {
  return listSetups(db, libraryId === undefined ? undefined : checkId(libraryId, 'library id'));
}

export function setupGet(db: Database.Database, id: number): SetupDoc {
  return setupDoc(db, checkId(id));
}

const setupSnap = (db: Database.Database, id: number, libraryId: number): EditSnapshot => ({
  kind: 'setup',
  id,
  libraryId,
  value: loadCalculationSetup(db, id),
});

export function setupSave(
  ctx: DataContext,
  req: { id?: number; libraryId: number; setup: CalculationSetup },
): SetupDoc {
  const s = checkSetup(req.setup);
  if (req.id === undefined) {
    const libraryId = checkId(req.libraryId, 'library id');
    requireEditable(ctx.db, libraryId);
    const id = createSetup(ctx.db, libraryId, s);
    commit(
      ctx,
      `Create setup "${s.name}"`,
      { kind: 'setup', id, libraryId },
      setupSnap(ctx.db, id, libraryId),
      { kind: 'setup', id, libraryId },
    );
    return setupDoc(ctx.db, id);
  }
  const id = checkId(req.id);
  const libraryId = getSetupLibraryId(ctx.db, id);
  if (libraryId === undefined) fail(`No calculation setup with id ${id}`);
  requireEditable(ctx.db, libraryId);
  const before = setupSnap(ctx.db, id, libraryId);
  replaceSetup(ctx.db, id, s);
  commit(ctx, `Edit setup "${s.name}"`, before, setupSnap(ctx.db, id, libraryId), {
    kind: 'setup',
    id,
    libraryId,
  });
  return setupDoc(ctx.db, id);
}

export function setupDelete(ctx: DataContext, id: number): void {
  checkId(id);
  const libraryId = getSetupLibraryId(ctx.db, id);
  if (libraryId === undefined) fail(`No calculation setup with id ${id}`);
  requireEditable(ctx.db, libraryId);
  const before = setupSnap(ctx.db, id, libraryId);
  deleteSetup(ctx.db, id);
  commit(
    ctx,
    `Delete setup "${(before.value as CalculationSetup).name}"`,
    before,
    { kind: 'setup', id, libraryId },
    { kind: 'setup', id, libraryId, deleted: true },
  );
}

// ---- Parameters ---------------------------------------------------------------------------------

export function parametersGet(db: Database.Database, libraryId: number): ParametersDoc {
  return parametersDoc(db, checkId(libraryId, 'library id'));
}

/** What the parameters of a setup's sets are now. */
export function parametersStored(db: Database.Database, refs: unknown): StoredParameterDto[] {
  return storedParameters(db, readParameterSets({ parameters: refs, sets: [] }).parameters);
}

export function parametersSave(
  ctx: DataContext,
  libraryId: number,
  parameters: Parameter[],
): ParametersDoc {
  checkId(libraryId, 'library id');
  const params = checkParameters(parameters);
  if (params.some((p) => p.scope === 'database')) {
    fail('Database parameters belong to the whole database, not to a project');
  }
  requireEditable(ctx.db, libraryId);
  const library = parametersDoc(ctx.db, libraryId).library;
  const snap = (value: Parameter[]): EditSnapshot => ({
    kind: 'parameters',
    id: libraryId,
    libraryId,
    value,
  });
  const before = snap(loadParameters(ctx.db, libraryId));
  replaceLibraryParameters(ctx.db, libraryId, params);
  commit(ctx, `Edit parameters of "${library}"`, before, snap(loadParameters(ctx.db, libraryId)), {
    kind: 'parameters',
    id: libraryId,
    libraryId,
  });
  return parametersDoc(ctx.db, libraryId);
}

export function databaseParametersGet(db: Database.Database): DatabaseParametersDoc {
  return { parameters: loadDatabaseParameters(db) };
}

/** Replaces the database parameters. They belong to no library, so none is read-only. */
export function databaseParametersSave(
  ctx: DataContext,
  parameters: Parameter[],
): DatabaseParametersDoc {
  const params = checkParameters(parameters);
  if (params.some((p) => p.scope !== 'database')) fail('Expected database parameters only');
  const snap = (): EditSnapshot => ({
    kind: 'database-parameters',
    id: 0,
    libraryId: 0,
    value: loadDatabaseParameters(ctx.db),
  });
  const before = snap();
  replaceDatabaseParameters(ctx.db, params);
  commit(ctx, 'Edit database parameters', before, snap(), {
    kind: 'database-parameters',
    id: 0,
    libraryId: 0,
  });
  return databaseParametersGet(ctx.db);
}

// ---- Goal and scope -------------------------------------------------------------------

export function goalScopeGet(db: Database.Database, libraryId: number): GoalScopeDoc {
  return goalScopeDoc(db, checkId(libraryId, 'library id'));
}

export function goalScopeSave(ctx: DataContext, libraryId: number, fields: unknown): GoalScopeDoc {
  projectTextsSave(ctx, 'goal-scope', libraryId, fields);
  return goalScopeDoc(ctx.db, libraryId);
}

// ---- Interpretation -------------------------------------------------------------------

export function interpretationGet(db: Database.Database, libraryId: number): InterpretationDoc {
  return interpretationDoc(db, checkId(libraryId, 'library id'));
}

export function interpretationSave(
  ctx: DataContext,
  libraryId: number,
  fields: unknown,
): InterpretationDoc {
  projectTextsSave(ctx, 'interpretation', libraryId, fields);
  return interpretationDoc(ctx.db, libraryId);
}

/** Replaces the texts of a project's page, as one undo step. */
function projectTextsSave<K extends ProjectPageKind>(
  ctx: DataContext,
  page: K,
  libraryId: number,
  fields: unknown,
): void {
  checkId(libraryId, 'library id');
  const { name, article } = PROJECT_PAGES[page];
  const stored = loadProjectTexts(ctx.db, page, libraryId);
  // The stored text passes unchanged (an older database's free-text LCA type stays until changed).
  const next = PROJECT_PAGES[page].check(fields, stored);
  const r = ctx.db.prepare('SELECT name, kind FROM libraries WHERE id = ?').get(libraryId) as
    { name: string; kind: string } | undefined;
  if (!r) fail(`No library with id ${libraryId}`);
  if (r.kind !== 'project') fail(`Only a project has ${article} ${name} that can be edited.`);
  const ref = { kind: page, id: libraryId, libraryId };
  replaceProjectTexts(ctx.db, page, libraryId, next);
  commit(
    ctx,
    `Edit ${name} of "${r.name}"`,
    { ...ref, value: stored },
    { ...ref, value: loadProjectTexts(ctx.db, page, libraryId) },
    ref,
  );
}

// ---- A project's libraries ------------------------------------------------------------

export function projectLibrariesGet(db: Database.Database, libraryId: number): ProjectLibrariesDoc {
  return projectLibrariesDoc(db, checkId(libraryId, 'library id'));
}

const MAX_PROJECT_LIBRARIES = 1000;

export function projectLibrariesSave(
  ctx: DataContext,
  libraryId: number,
  libraryIds: unknown,
): ProjectLibrariesDoc {
  checkId(libraryId, 'library id');
  if (!Array.isArray(libraryIds)) fail('Invalid libraries: expected a list of library ids');
  if (libraryIds.length > MAX_PROJECT_LIBRARIES) fail('Too many libraries');
  const ids = libraryIds.map((v) => checkId(v, 'library id'));
  const project = libraryRowById(ctx.db, libraryId);
  if (!project) fail(`No library with id ${libraryId}`);
  if (project.kind !== 'project') fail('Only a project has a library list that can be edited.');
  const seen = new Set<number>();
  for (const id of ids) {
    if (id === libraryId) fail('A project cannot list itself as one of its libraries.');
    if (seen.has(id)) fail('A library is listed twice.');
    seen.add(id);
    if (!libraryRowById(ctx.db, id)) fail(`No library with id ${id}`);
  }
  const snap = (value: number[]): EditSnapshot => ({
    kind: 'project-libraries',
    id: libraryId,
    libraryId,
    value,
  });
  const current = () => loadProjectLibraries(ctx.db, libraryId).map((l) => l.id);
  const before = snap(current());
  replaceProjectLibraries(ctx.db, libraryId, ids);
  commit(ctx, `Edit libraries of "${project.name}"`, before, snap(current()), {
    kind: 'project-libraries',
    id: libraryId,
    libraryId,
  });
  return projectLibrariesDoc(ctx.db, libraryId);
}

// ---- Search -------------------------------------------------------------------------------------

export function searchProcessList(
  db: Database.Database,
  req: { text: string; limit?: number },
): ProcessSummary[] {
  const text = checkText(req.text);
  return listProcessSummaries(db, { text, limit: checkLimit(req.limit, 50, 200) }).items;
}

export function searchSubstanceList(
  db: Database.Database,
  req: { text: string; compartment?: string; limit?: number },
): SubstanceSummary[] {
  const text = checkText(req.text);
  const compartment = req.compartment === undefined ? undefined : checkText(req.compartment);
  const limit = checkLimit(req.limit, 50, 200);
  const hits = searchSubstances(db, text, compartment === undefined ? limit : 2000);
  return hits
    .filter((h) => compartment === undefined || h.compartment === compartment)
    .slice(0, limit)
    .map((h) => ({
      id: h.id,
      name: h.name,
      compartment: h.compartment,
      unit: h.unit,
      ...(h.cas !== undefined && { cas: h.cas }),
    }));
}

const PRODUCT_REF_KINDS: readonly ProductRefKind[] = [
  'product',
  'wasteTreatment',
  'wasteScenario',
  'stage',
];
const STAGE_TYPE_NAMES: readonly StageType[] = [
  'assembly',
  'life cycle',
  'disposal scenario',
  'disassembly',
  'reuse',
];

function checkList<T extends string>(v: unknown, allowed: readonly T[], what: string): T[] {
  if (!Array.isArray(v) || v.some((x) => !allowed.includes(x as T))) fail(`Invalid ${what}`);
  return v as T[];
}

export function searchProductList(
  db: Database.Database,
  req: { text: string; limit?: number } & ProductFilter,
): ProductRef[] {
  const filter: ProductFilter = {
    ...(req.kinds !== undefined && { kinds: checkList(req.kinds, PRODUCT_REF_KINDS, 'kinds') }),
    ...(req.stageTypes !== undefined && {
      stageTypes: checkList(req.stageTypes, STAGE_TYPE_NAMES, 'stage types'),
    }),
  };
  return searchProducts(db, checkText(req.text), checkLimit(req.limit, 50, 200), filter);
}

/** Explorer search: the library filter is applied in SQL, before the limit. */
export function searchExplorer(
  db: Database.Database,
  req: { text: string; libraryId?: number; limit?: number },
): ExplorerSearch {
  const text = checkText(req.text);
  const limit = checkLimit(req.limit, 100, 200);
  const libraryId = req.libraryId === undefined ? undefined : checkId(req.libraryId, 'library id');
  const lib = libraryId === undefined ? {} : { libraryId };
  // A text without letters or digits matches nothing (the stage LIKE filter would match all).
  if (!/[\p{L}\p{N}]/u.test(text))
    return { stages: [], stageTotal: 0, processes: [], processTotal: 0 };
  const page = listProcessSummaries(db, { ...lib, text, limit });
  return {
    stages: listStageSummaries(db, { ...lib, text, limit }),
    stageTotal: countStageSummaries(db, { ...lib, text }),
    processes: page.items,
    processTotal: page.total,
  };
}

const MAX_RESOLVE = 500;

/**
 * The given names that no process, waste treatment, waste scenario or stage provides; with
 * `libraryId`, also those that only libraries outside that library's link order provide.
 */
export function resolveNameList(
  db: Database.Database,
  req: { names: string[]; libraryId?: number; materials?: boolean },
): ResolveResult {
  if (!isObject(req) || !Array.isArray(req.names)) fail('Invalid names');
  if (req.names.length > MAX_RESOLVE) fail(`Too many names (at most ${MAX_RESOLVE})`);
  const names = req.names.map((n) => checkText(n, 'name'));
  const providers = providersByName(db, names, { materials: req.materials === true });
  const unlinked = resolveNames(db, names, providers);
  if (req.libraryId === undefined) return { unlinked };
  const library = libraryRowById(db, checkId(req.libraryId, 'library id'));
  if (!library) fail(`No library with id ${req.libraryId}`);
  const order = new Set(linkOrderOf(db, library).map((l) => l.name));
  const elsewhere: { name: string; libraries: string[] }[] = [];
  for (const [name, libraries] of providers) {
    if (libraries.length > 0 && !libraries.some((l) => order.has(l))) {
      elsewhere.push({ name, libraries });
    }
  }
  return { unlinked, elsewhere };
}
