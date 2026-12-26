/**
 * Plain-data shapes that cross the IPC boundary (structured-clone safe: no Maps, no typed arrays,
 * no class instances). Model types come from `src/core/model` and are already plain data.
 */
import type {
  CalculationSetup,
  ImportFormat,
  ImportSummary,
  Library,
  Parameter,
  Process,
  ProcessKind,
  ProductStage,
  ProjectPageKind,
  ProjectPageTexts,
  ResultTable,
  StageType,
  TakenName,
  ParameterRef,
  ParameterSets,
} from '../core/model';
import type { ReviewDecision, ReviewGroup, ReviewRow } from '../core/mapping/review';
import type {
  AiCheckedProposal,
  AiFeature,
  AiModelInfo,
  AiProviderId,
  AiRunStatus,
  AiUsage,
} from '../core/ai/types';

export type LibraryKind = Library['kind'];

export interface LibraryInfo {
  id: number;
  name: string;
  kind: LibraryKind;
  comment?: string;
  /** Only `project` libraries can be edited; the others are read-only (copy to a project). */
  editable: boolean;
  counts: { processes: number; stages: number; setups: number; methods: number };
  /** A project's default method and NW set: new calculation setups start with them. */
  defaultMethod?: MethodRef;
}

/** Which of these product names a project already uses, apart from the item that gives them. */
export interface TakenNamesRequest {
  libraryId: number;
  names: string[];
  /** The stored item being edited: the names it has stored pass. */
  item?: { kind: 'process' | 'stage'; id: number };
}

/** A process or product stage that links to what is about to be deleted. */
export interface DependentUser {
  kind: 'process' | 'stage';
  id: number;
  name: string;
  library: string;
}

/** How many of a library's processes and product stages link to it. */
export interface DependentsPerLibrary {
  library: string;
  processes: number;
  stages: number;
}

/** A setup that names what is about to be deleted. */
export interface DependentSetup {
  id: number;
  name: string;
  library: string;
  /** The library whose product of the same name it would use instead; without one it stops. */
  instead?: string;
}

/**
 * What uses a process, product stage or library. `users` stop its delete;
 * setups and default methods don't, but can't be calculated without it.
 */
export interface Dependents {
  /** Libraries with users, in id order; empty when it can be deleted. */
  libraries: DependentsPerLibrary[];
  /** The first users (at most 200), in the libraries' order. */
  users: DependentUser[];
  /**
   * Read-only libraries that use the library being deleted while it uses them too: none of them
   * can be edited, so this doesn't stop the delete.
   */
  mutual: DependentsPerLibrary[];
  /** Setups that name one of its products or, for a library, one of its methods. */
  setups: DependentSetup[];
  /** Libraries whose default method is in the library. */
  defaultMethodOf: string[];
  /**
   * Product names that another item of its library provides too (from an import). Links can't
   * choose between them, so what names them isn't among the users.
   */
  shared?: TakenName[];
}

/** A copied process or product stage, with what to check in it (its project's parameters). */
export type Copied<Doc> = Doc & { note?: string };

/** A method (and optionally one of its NW sets) by name, as a calculation setup names it. */
export type MethodRef = NonNullable<CalculationSetup['method']>;

export interface Page<T> {
  items: T[];
  /** Number of matches before paging. */
  total: number;
  offset: number;
}

// ---- Processes ----------------------------------------------------------------------------------

export interface ProcessSummary {
  id: number;
  libraryId: number;
  library: string;
  name: string;
  kind: ProcessKind;
  categoryType: string;
  /** Category path of the first product (or waste output), `\` or `/` separated as stored. */
  category: string;
  products: string[];
}

export interface ProcessQuery {
  libraryId?: number;
  categoryType?: string;
  kind?: ProcessKind;
  /** Category path prefix (matched case-insensitively, either separator). */
  category?: string;
  /** Match `category` exactly instead of as a prefix (`''` or absent: processes without one). */
  exactCategory?: boolean;
  /** Full-text search (FTS5) over process and product names. */
  text?: string;
  offset?: number;
  /** Default 200, at most 1000. */
  limit?: number;
}

/** One category-type / category node of a library's tree with how many processes it holds. */
export interface CategoryCount {
  categoryType: string;
  category: string;
  count: number;
}

export interface ProcessDoc {
  id: number;
  libraryId: number;
  library: string;
  editable: boolean;
  process: Process;
}

// ---- Product stages -----------------------------------------------------------------------------

export interface StageSummary {
  id: number;
  libraryId: number;
  library: string;
  /** The first product's name (stages have no name of their own). */
  name: string;
  stageType: StageType;
  category: string;
  unverified: boolean;
}

export interface StageQuery {
  libraryId?: number;
  stageType?: StageType;
  text?: string;
  /** Most stages returned (all when left out). */
  limit?: number;
}

export interface StageDoc {
  id: number;
  libraryId: number;
  library: string;
  editable: boolean;
  stage: ProductStage;
}

// ---- Methods ------------------------------------------------------------------------------------

export interface MethodSummary {
  id: number;
  libraryId: number;
  library: string;
  name: string;
  category?: string;
}

export interface MethodInfo extends MethodSummary {
  /** In a project library: can be edited and deleted; others are copied first. */
  editable: boolean;
  comment?: string;
  version?: string;
  useDamage: boolean;
  useNormalization: boolean;
  useWeighting: boolean;
  useAddition: boolean;
  weightingUnit?: string;
  impactCategories: { name: string; unit: string; factorCount: number }[];
  /** Each damage category with its damage factors, in stored order. */
  damageCategories: {
    name: string;
    unit: string;
    factors: { impactCategory: string; factor: number }[];
  }[];
  /**
   * Each NW set with one row per category (damage or impact, by `level`): normalisation as
   * stored (1/N, multiplied), and weighting. A step the set doesn't give for a category is absent.
   */
  nwSets: {
    name: string;
    level: 'damage' | 'impact';
    values: { category: string; normalization?: number; weighting?: number }[];
  }[];
}

/** One characterisation factor, as stored (value in `unit`). */
export interface MethodFactorRow {
  /** The stored row (for Edit and Delete in a project method). */
  id: number;
  substance: string;
  compartment: string;
  subCompartment: string;
  cas?: string;
  /** A regional factor's location (stored; v1 calculations use only global factors). */
  location?: string;
  value: number;
  unit: string;
}

/** A characterisation factor as the factor form sends it. */
export type MethodFactorInput = Omit<MethodFactorRow, 'id'>;

/** The characterisation factors of one impact category, in stored order. */
export interface MethodFactors {
  impactCategory: string;
  unit: string;
  rows: MethodFactorRow[];
  /** Factors stored; `rows` stops at `MAX_METHOD_FACTORS` (then `truncated`). */
  total: number;
  truncated: boolean;
}

// ---- Calculation setups -------------------------------------------------------------------------

export interface SetupSummary {
  id: number;
  libraryId: number;
  library: string;
  name: string;
  calculation: CalculationSetup['calculation'];
  method?: string;
  nwSet?: string;
  productCount: number;
}

export interface SetupDoc {
  id: number;
  libraryId: number;
  library: string;
  editable: boolean;
  setup: CalculationSetup;
}

// ---- Reference data and search ------------------------------------------------------------------

export interface UnitInfo {
  name: string;
  quantity: string;
  factor: number;
  referenceUnit: string;
}

export interface SubstanceSummary {
  id: number;
  name: string;
  compartment: string;
  unit: string;
  cas?: string;
}

/**
 * What a linkable name belongs to: a process product, the output of a waste treatment or waste
 * scenario process, or a product stage (its first product).
 */
export type ProductRefKind = 'product' | 'wasteTreatment' | 'wasteScenario' | 'stage';

/** Which names `search:products` returns; every kind when a field is left out. */
export interface ProductFilter {
  kinds?: ProductRefKind[];
  /** Limits `stage` hits to these stage types. */
  stageTypes?: StageType[];
}

/** Explorer search: stages and processes matching a text, filtered by library before the limit. */
export interface ExplorerSearch {
  stages: StageSummary[];
  stageTotal: number;
  processes: ProcessSummary[];
  processTotal: number;
}

/**
 * Something a technosphere line, a waste destination, a stage line or a setup can name: a process
 * product, a waste treatment or waste scenario output, or a product stage.
 */
export interface ProductRef {
  product: string;
  unit: string;
  source: 'process' | 'stage';
  kind: ProductRefKind;
  /** Only for `kind: 'stage'`. */
  stageType?: StageType;
  /** Process or stage id. */
  id: number;
  libraryId: number;
  library: string;
  libraryKind: LibraryKind;
}

export interface ParametersDoc {
  libraryId: number;
  library: string;
  editable: boolean;
  /** The library's own (project) parameters. */
  parameters: Parameter[];
  /** The database parameters, which its processes and stages can use too. */
  database: Parameter[];
}

/** The database parameters: one per name, visible in every project and library. */
export interface DatabaseParametersDoc {
  parameters: Parameter[];
}

/** A library named in a project's library list. */
export interface LibraryItem {
  id: number;
  name: string;
  kind: LibraryKind;
}

/**
 * A project's libraries: what it links to after itself, in link-preference order.
 */
export interface ProjectLibrariesDoc {
  libraryId: number;
  library: string;
  kind: LibraryKind;
  /** Only a project has a library list that can be edited. */
  editable: boolean;
  /** The libraries linked after this one: the saved list, or the default when none is saved. */
  linked: LibraryItem[];
  /** True when no list is saved, so `linked` is the default (every aggregated library). */
  isDefault: boolean;
  /** Every library except this one, by name (what can be added). */
  available: LibraryItem[];
}

/** `search:resolve`: names that link to nothing, and (for a library) names provided only elsewhere. */
export interface ResolveResult {
  /** Names that nothing in the database provides. */
  unlinked: string[];
  /**
   * With `libraryId`: names that no library in that library's link order provides, with the
   * libraries that do.
   */
  elsewhere?: { name: string; libraries: string[] }[];
}

/** A project's page of texts. */
export interface ProjectTextsDoc<K extends ProjectPageKind> {
  libraryId: number;
  library: string;
  /** Only a project library's texts can be edited. */
  editable: boolean;
  /** Only fields with text are present. */
  fields: ProjectPageTexts<K>;
}

/** A project's interpretation. */
export type InterpretationDoc = ProjectTextsDoc<'interpretation'>;

/** A project's goal and scope. */
export interface GoalScopeDoc extends ProjectTextsDoc<'goal-scope'> {
  /** The project's default method and NW set, shown with the LCIA method field. */
  defaultMethod?: MethodRef;
}

// ---- Edit history (app-level undo/redo of saves) ------------------------------------------------

export type ChangeKind =
  | 'process'
  | 'stage'
  | 'setup'
  | 'parameters'
  /** The database parameters; `id` and `libraryId` are 0. */
  | 'database-parameters'
  | ProjectPageKind
  | 'project-libraries'
  /** A method or one of its factors; `id` is the method's. */
  | 'method';

export interface ChangeRef {
  kind: ChangeKind;
  /** Object id; the library id for `parameters`, a project's pages and `project-libraries`. */
  id: number;
  libraryId: number;
  /** True when the object no longer exists after the change. */
  deleted?: boolean;
}

/** A stored object an editor can open. */
export interface ObjectRef {
  kind: 'process' | 'stage' | 'setup';
  id: number;
}

export interface EditState {
  canUndo: boolean;
  canRedo: boolean;
  /** e.g. `Edit process "Injection moulding"`. */
  undoLabel?: string;
  redoLabel?: string;
}

export interface EditChanged {
  state: EditState;
  changed: ChangeRef[];
}

// ---- Calculation --------------------------------------------------------------------------------

export type MappingMode = 'off' | 'accepted' | 'proposed';

export interface CalcRequest {
  /** The setup as edited (it need not be saved). */
  setup: CalculationSetup;
  /** Link-preference order; default: the setup's project libraries, then every aggregated library. */
  libraries?: string[];
  /** Library holding the method, when several libraries have a method of that name. */
  methodLibrary?: string;
  /** Flow mapping at calculation. Default `accepted`. */
  mapping?: MappingMode;
}

export type CalcStage =
  'queued' | 'loading' | 'mapping' | 'building' | 'solving' | 'impacts' | 'done';

export const CALC_STAGES: readonly CalcStage[] = [
  'queued',
  'loading',
  'mapping',
  'building',
  'solving',
  'impacts',
  'done',
];

export interface CalcProgress {
  calcId: string;
  stage: CalcStage;
  /** 0-1, monotonic per calculation. */
  fraction: number;
  /** With parameter sets: which one is being calculated, from 1. */
  set?: { number: number; of: number };
}

/** The input parameters a calculation of the setup would use. */
export interface UsedParameterDto {
  ref: ParameterRef;
  value: number;
}

/** What a parameter set's parameter is now: its value, or why a set can't change it. */
export type StoredParameterDto =
  { value: number } | { problem: 'missing' | 'ambiguous' | 'calculated' };

export interface DiagnosticDto {
  severity: 'error' | 'warning' | 'info';
  code: string;
  message: string;
  item?: string;
}

export interface IndicatorDto {
  name: string;
  unit: string;
}

export type ResultTableName =
  | 'inventory'
  | 'characterization'
  | 'damage'
  | 'normalization'
  | 'weighting'
  | 'contribution'
  /** Substances in the result without a characterisation factor, with their amounts. */
  | 'checks'
  /** Materials without waste type: only when the result has any. */
  | 'wasteTypes';

export interface CalcSummary {
  calcId: string;
  setupName: string;
  calculation: CalculationSetup['calculation'];
  /** What was calculated: the setup's product lines, and its switches. */
  products: { amount: number; unit: string; product: string; project: string }[];
  excludeInfrastructure: boolean;
  excludeLongTerm: boolean;
  /** The sets behind the columns: one each, or one per product and set in a Compare. */
  parameterSets?: ParameterSets;
  method?: string;
  /** The library of the method the calculation used. */
  methodLibrary?: string;
  nwSet?: string;
  libraries: string[];
  mapping: MappingMode;
  /**
   * Value columns: Analyze `Total`, the product, then direct inputs; Compare one per product; with
   * parameter sets one per set (Compare: per product and set).
   */
  columns: string[];
  tables: ResultTableName[];
  /**
   * The indicators the method gives, with their categories: for the Inventory tab, Process
   * contribution, Tree and Network. Empty without a method.
   */
  indicatorSteps: { step: IndicatorStepName; categories: IndicatorDto[] }[];
  singleScore?: { unit: string; values: number[] };
  activities: number;
  flows: number;
  durationMs: number;
  diagnostics: DiagnosticDto[];
  /** Counts of diagnostics by code (the list above is capped). */
  diagnosticCounts: Record<string, number>;
}

export interface CalcDone {
  calcId: string;
  status: 'ok' | 'error' | 'cancelled';
  summary?: CalcSummary;
  error?: { message: string; diagnostics: DiagnosticDto[] };
}

/** The Indicator lists, besides the Inventory tab's Amount (B22, B25). */
export type IndicatorStepName =
  'Characterization' | 'Damage assessment' | 'Normalization' | 'Weighting' | 'Single score';

/** One indicator of a contribution view. */
export interface IndicatorChoiceDto {
  step: IndicatorStepName;
  /** One of the step's `categories` in `CalcSummary.indicatorSteps` (default the first). */
  category?: string;
}

/** An Inventory tab view other than Amount: the inventory characterised for one indicator. */
export interface InventoryIndicatorDto extends IndicatorChoiceDto {
  /** Fraction 0-1 of |Total| in `column`: rows below it are summed as `Remaining substances`. */
  cutoff?: number;
  column?: number;
}

export interface ResultTableQuery {
  calcId: string;
  table: ResultTableName;
  /** `contribution` only (default: the single score, else the first impact category). */
  indicator?: IndicatorChoiceDto;
  /** `inventory` only: overrides the setup's per-sub-compartment switch. */
  perSubCompartment?: boolean;
  /** `inventory` only: characterised for this indicator instead of the amounts. */
  inventoryIndicator?: InventoryIndicatorDto;
  /** Damage, normalisation and weighting per impact category. */
  perImpactCategory?: boolean;
}

export type { ResultTable };

export interface NetworkQuery {
  calcId: string;
  column?: number;
  /** Default: the single score, else the first impact category. */
  indicator?: IndicatorChoiceDto;
  /** Hide nodes below this share of the column's |result| (0-1). Display only. */
  cutoff?: number;
  /**
   * At most this many nodes (largest |cumulative| first; the root always kept), plus the
   * `connector` nodes that link them. Default 60, at most `MAX_NETWORK_NODES`.
   */
  maxNodes?: number;
}

/** The most nodes a network query answers, whatever `maxNodes` asks for. */
export const MAX_NETWORK_NODES = 500;

export interface NetworkNodeDto {
  /** Negative for the "Total" over several products. */
  activity: number;
  product: string;
  /** The product, with the process's name added where two processes of a library share it. */
  label: string;
  processName: string;
  library: string;
  unit: string;
  amount: number;
  /** For the chosen indicator. */
  direct: number;
  cumulative: number;
  /** cumulative / |the column's result|. */
  share: number;
  /** Below the cut-off or past `maxNodes`, but shown because it links another node to the root. */
  connector?: true;
}

export interface NetworkEdgeDto {
  from: number;
  to: number;
  amount: number;
  cumulative: number;
  share: number;
}

export interface NetworkDto {
  indicator: IndicatorDto;
  root: number;
  nodes: NetworkNodeDto[];
  edges: NetworkEdgeDto[];
  /** Nodes left out because they are below the cut-off. */
  hiddenByCutoff: number;
  /** Nodes above the cut-off left out because of `maxNodes`. */
  hiddenByMaxNodes: number;
}

export interface TreeQuery {
  calcId: string;
  column?: number;
  /** As in `NetworkQuery`. */
  indicator?: IndicatorChoiceDto;
  cutoff?: number;
  maxDepth?: number;
}

export interface TreeNodeDto {
  /** Negative for the "Total" over several products. */
  activity: number;
  product: string;
  /** The product, with the process's name added where two processes of a library share it. */
  label: string;
  processName: string;
  library: string;
  unit: string;
  amount: number;
  /** Chosen indicator, for `amount`. */
  value: number;
  share: number;
  loop?: boolean;
  children: TreeNodeDto[];
  /** Children left out because the tree reached its node limit. */
  truncated?: boolean;
}

export interface TreeDto {
  indicator: IndicatorDto;
  root: TreeNodeDto;
  /** The tree reached its node limit (raise the cut-off to see the rest). */
  truncated: boolean;
}

export interface ExportRequest {
  calcId: string;
  tables: ResultTableName[];
  format: 'csv' | 'xlsx';
  /** `contribution`: its indicator (default: the single score, else the first impact category). */
  indicator?: IndicatorChoiceDto;
  /** Damage, normalisation and weighting per impact category (methods with damage categories). */
  perImpactCategory?: boolean;
  /** `inventory`: the Inventory tab's per-sub-compartment switch (default: the setup's). */
  perSubCompartment?: boolean;
  /** `inventory`: the Inventory tab's indicator view, as shown (default: the amounts). */
  inventoryIndicator?: InventoryIndicatorDto;
  /** Write here instead of asking with a save dialog (tests). */
  path?: string;
}

export interface ExportResult {
  /** Undefined when the user cancelled the dialog. */
  path?: string;
  files: string[];
}

/** One chart as a picture, in both kinds: the file name chosen decides which is written. */
export interface SaveChartRequest {
  /** The suggested file name, without its ending. */
  name: string;
  png: Uint8Array;
  svg: string;
}

export interface SaveChartResult {
  /** Undefined when the user cancelled the dialog. */
  path?: string;
}

// ---- Database -----------------------------------------------------------------------------------

export interface OpenDbRequest {
  /** Open this file; without it a native dialog asks. */
  path?: string;
  /** Create a new database (save dialog) instead of opening one. */
  create?: boolean;
}

// ---- Data: import wizard, history, libraries -------------------------------------------

/** What the wizard's worker is doing. */
export type ImportPhase = 'reading' | 'ready' | 'reviewing' | 'saving' | 'done' | 'failed';

/** Where an import goes: a new library, or an existing one by name (its kind is kept). */
export interface ImportDestination {
  name: string;
  kind: LibraryKind;
}

export interface ImportPreview {
  sessionId: string;
  path: string;
  fileName: string;
  bytes: number;
  format: ImportFormat;
  /** The importer's label, e.g. `openLCA JSON-LD package`. */
  formatLabel: string;
  confidence: 'certain' | 'likely';
  /** The dry run's summary: counts, truncation, diagnostics (first 200 per code). */
  summary: ImportSummary;
  /**
   * Problems that stop the import (e.g. a template before any units). The wizard shows them and
   * disables Import.
   */
  blockers: string[];
  /** The default destination. */
  library: ImportDestination;
  /** The catalog entry the file came from, when the wizard was opened from the catalog. */
  catalogId?: string;
  /** Distinct elementary flows used by the file's processes, and how many exchanges use them. */
  flows: number;
  exchanges: number;
  durationMs: number;
}

/** Mapping review rows and decisions (defined with the review logic in `core/mapping/review.ts`). */
export type {
  ReviewDecision,
  ReviewFlow,
  ReviewGroup,
  ReviewOutcome,
  ReviewRow,
} from '../core/mapping/review';

export interface MappingReview {
  sessionId: string;
  methodId: number;
  method: string;
  /** Flow lists the method's CFs use, most CFs first. */
  methodLists: string[];
  rows: ReviewRow[];
  counts: Record<ReviewGroup, number>;
}

/** What a record kind's matches in the destination are called and how they were matched. */
export interface ReplacementGroup {
  /** `process`, `productStage`, `calculationSetup`, `method` or `parameters`. */
  kind: string;
  /** Processes with an identifier match by it; everything else by name. */
  by: 'identifier' | 'name';
  count: number;
  /** The first few names (at most 5). */
  names: string[];
}

/** What importing the previewed file into a library would replace there. */
export interface ImportReplacements {
  /** The library asked about. */
  library: string;
  /** False for a library that doesn't exist yet: nothing is replaced. */
  exists: boolean;
  /** Groups with at least one match, in kind order. */
  groups: ReplacementGroup[];
  total: number;
}

/** A database parameter the file defines differently from the database. */
export interface DatabaseParameterConflict {
  current: Parameter;
  imported: Parameter;
}

export interface ImportCommitRequest {
  sessionId: string;
  library: ImportDestination;
  decisions: ReviewDecision[];
  /** Names of the database parameters to replace; other existing ones are skipped. */
  replaceDatabaseParameters?: string[];
}

export interface ImportResult {
  importId: number;
  /** The library the import stored into, if any. */
  library?: string;
  libraryId?: number;
  counts: Record<string, number>;
  /** Records of each kind that replaced ones already in the library (kinds with none left out). */
  replaced: Record<string, number>;
  /** Database parameters that kept their value: the file's were skipped. */
  parametersKept: number;
  rules: { inserted: number; updated: number; kept: number };
  durationMs: number;
}

export interface ImportProgress {
  sessionId: string;
  phase: ImportPhase;
  /** 0-1 when the importer reports a total; absent otherwise. */
  fraction?: number;
}

/** Sent when a preview or commit ends (one per step). */
export interface ImportDone {
  sessionId: string;
  step: 'preview' | 'commit';
  status: 'ok' | 'error' | 'cancelled';
  preview?: ImportPreview;
  result?: ImportResult;
  error?: string;
}

/** The wizard's session as main holds it, so the wizard can resume after navigation. */
export interface ImportSessionState {
  sessionId: string;
  path: string;
  phase: ImportPhase;
  fraction?: number;
  catalogId?: string;
  preview?: ImportPreview;
  result?: ImportResult;
  error?: string;
}

export interface ImportHistoryItem {
  id: number;
  file: string;
  fileName: string;
  format: ImportFormat;
  frontEnd: string;
  kind: string;
  project?: string;
  libraryId?: number;
  /** The library's name now, absent when it was deleted (or the import stored no library). */
  library?: string;
  importedAt: string;
  counts: Record<string, number>;
  /** As `ImportResult.replaced`; empty for imports recorded before it was kept. */
  replaced: Record<string, number>;
  diagnosticCounts: Record<string, number>;
  errors: number;
  warnings: number;
  truncated: boolean;
  incompleteItem?: string;
}

export interface ImportHistoryDetail extends ImportHistoryItem {
  lastRow: number;
  details?: Record<string, string>;
  /** Diagnostics kept (at most 200 per code); `diagnosticCounts` has the full counts. */
  keptDiagnostics: number;
}

export interface DiagnosticRow extends DiagnosticDto {
  /** 1-based row or line of the file, when known. */
  row?: number;
}

export interface DiagnosticsQuery {
  importId: number;
  severity?: DiagnosticDto['severity'];
  code?: string;
  /** Matches message or item, case-insensitively. */
  text?: string;
  offset?: number;
  /** Default 200, at most 1000. */
  limit?: number;
}

/** Why saved data changed outside the edit history (every screen reloads). */
export interface DataChanged {
  reason:
    | 'import'
    | 'library-created'
    | 'library-renamed'
    | 'library-deleted'
    | 'library-defaults'
    | 'rules';
  libraryId?: number;
}

export interface SeedRulesResult {
  files: { file: string; inserted: number; updated: number; kept: number; skipped: number }[];
}

export type TemplateKind = 'process' | 'cf';

// ---- AI assistant ----

export type {
  AiCheckedProposal,
  AiFeature,
  AiFlowRef,
  AiModelInfo,
  AiProviderId,
  AiRunStatus,
  AiUsage,
} from '../core/ai/types';

export interface AiProviderInfo {
  id: AiProviderId;
  label: string;
  /** False for providers listed as coming later. */
  available: boolean;
}

/** What the renderer may know about the assistant's setup (never the key). */
export interface AiStatus {
  enabled: boolean;
  provider: AiProviderId;
  model: string;
  /** A key is stored for `provider`. */
  keyStored: boolean;
  /** `safeStorage` can encrypt on this system; without it no key can be stored. */
  encryptionAvailable: boolean;
  /** Enabled with a key: AI controls are shown. */
  ready: boolean;
  providers: AiProviderInfo[];
}

export interface AiSettingsUpdate {
  enabled?: boolean;
  provider?: AiProviderId;
  model?: string;
}

export interface AiKeyTestResult {
  ok: boolean;
  message: string;
  /** The provider's current models, when the test passed. */
  models?: AiModelInfo[];
}

/** A run's progress (one per model turn or tool call). */
export interface AiProgress {
  runId: string;
  feature: AiFeature;
  iteration: number;
  label: string;
  usage: AiUsage;
}

/** A mapping proposal the user can accept or reject (wizard and assistant). */
export interface AiMappingProposal extends AiCheckedProposal {
  /** Audit id (`ai_proposals.id`). */
  id: string;
  runId: string;
  model: string;
}

export interface AiRunSummary {
  runId: string;
  feature: AiFeature;
  status: AiRunStatus;
  model: string;
  usage: AiUsage;
  /** Estimated USD from known prices; absent when the model's prices are unknown. */
  costUsd?: number;
  iterations: number;
  /** For errors, refusals and limits. */
  message?: string;
}

export interface AiSuggestRequest {
  sessionId: string;
  methodId: number;
  /** Review row keys (unmatched rows), at most 25. */
  keys: string[];
}

export interface AiSuggestResult extends AiRunSummary {
  /** Valid proposals, now attached to the session (reload the review to see them). */
  proposals: AiMappingProposal[];
}

export type AiAskRequest =
  | { feature: 'search'; text: string }
  | { feature: 'equivalents'; processId: number }
  | { feature: 'map-gaps'; methodId: number; libraryId?: number };

export interface AiProcessCard {
  id: number;
  library: string;
  name: string;
}

/** Answer text cut at `[[process:ID]]` links (only ids a tool returned become links). */
export type AiAnswerSegment =
  { type: 'text'; text: string } | { type: 'process'; process: AiProcessCard };

export interface AiAnswer extends AiRunSummary {
  segments: AiAnswerSegment[];
  /** Linked processes in order of first mention. */
  processes: AiProcessCard[];
  /** `map-gaps`: proposals waiting for a decision (`ai:decide`). */
  proposals: AiMappingProposal[];
}

export interface AiDecideRequest {
  proposalId: string;
  action: 'accept' | 'reject';
}

export interface AiDecideResult {
  proposalId: string;
  decision: 'accepted' | 'rejected';
  ruleId?: number;
}

export interface AiActivityProposal {
  id: string;
  kind: 'mapping' | 'equivalent';
  source: string;
  target: string;
  factor?: number;
  condition?: string;
  confidence?: number;
  rationale?: string;
  decision?: 'accepted' | 'rejected' | 'overridden';
  decidedAt?: string;
  decidedBy?: string;
  ruleId?: number;
}

export interface AiActivityItem {
  runId: string;
  feature: AiFeature;
  provider: string;
  model: string;
  /** The request in a few words (search text, process or method name). */
  prompt?: string;
  startedAt: string;
  finishedAt?: string;
  status: AiRunStatus | 'running';
  iterations: number;
  usage: AiUsage;
  costUsd?: number;
  error?: string;
  proposals: AiActivityProposal[];
}

export interface AiUsageTotals {
  runs: number;
  usage: AiUsage;
  /** Sum over runs whose model prices are known. */
  costUsd: number;
}

// Support: log and crash locations, the issue report

export interface SupportInfo {
  appName: string;
  appVersion: string;
  electron: string;
  chrome: string;
  node: string;
  platform: string;
  arch: string;
  osVersion: string;
  packaged: boolean;
  userDataDir: string;
  logsDir: string;
  crashDumpsDir: string;
}

export interface SaveReportResult {
  /** Where the zip was written. */
  path: string;
  /** Entry names inside the zip. */
  files: string[];
  bytes: number;
}

/** An error or warning the renderer caught (`window` error and unhandled rejection events). */
export interface RendererLogEntry {
  level: 'error' | 'warn';
  message: string;
  stack?: string;
  /** The route (hash) the renderer was on. */
  source?: string;
}
