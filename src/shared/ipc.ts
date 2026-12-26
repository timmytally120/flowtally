/**
 * The single IPC contract between main and renderer. Every channel is declared
 * here once; main registers handlers and the preload exposes `window.lca` from it.
 */

import type {
  CalculationSetup,
  GoalScope,
  Interpretation,
  Parameter,
  Process,
  ProductStage,
  TakenName,
  ParameterRef,
} from '../core/model';
import type { CatalogItem, DownloadProgress } from './catalog';
import type {
  AiActivityItem,
  AiAnswer,
  AiAskRequest,
  AiDecideRequest,
  AiDecideResult,
  AiFeature,
  AiKeyTestResult,
  AiModelInfo,
  AiProgress,
  AiProviderId,
  AiSettingsUpdate,
  AiStatus,
  AiSuggestRequest,
  AiSuggestResult,
  AiUsageTotals,
  CalcDone,
  CalcProgress,
  DataChanged,
  ObjectRef,
  DiagnosticRow,
  DiagnosticsQuery,
  ImportCommitRequest,
  ImportReplacements,
  ImportDone,
  ImportHistoryDetail,
  ImportHistoryItem,
  ImportProgress,
  ImportSessionState,
  MappingReview,
  ReviewFlow,
  SeedRulesResult,
  TemplateKind,
  CalcRequest,
  CategoryCount,
  EditChanged,
  ExplorerSearch,
  ProductFilter,
  EditState,
  ExportRequest,
  ExportResult,
  Copied,
  Dependents,
  LibraryInfo,
  MethodRef,
  MethodFactorInput,
  MethodFactors,
  MethodInfo,
  MethodSummary,
  NetworkDto,
  NetworkQuery,
  OpenDbRequest,
  Page,
  GoalScopeDoc,
  InterpretationDoc,
  ProjectLibrariesDoc,
  ResolveResult,
  DatabaseParameterConflict,
  DatabaseParametersDoc,
  ParametersDoc,
  ProcessDoc,
  ProcessQuery,
  ProcessSummary,
  ProductRef,
  RendererLogEntry,
  ResultTable,
  ResultTableQuery,
  SaveChartRequest,
  SaveChartResult,
  SaveReportResult,
  SetupDoc,
  SetupSummary,
  StageDoc,
  StageQuery,
  StageSummary,
  SubstanceSummary,
  TakenNamesRequest,
  SupportInfo,
  TreeDto,
  TreeQuery,
  UnitInfo,
  StoredParameterDto,
  UsedParameterDto,
} from './dto';

export interface AppInfo {
  appVersion: string;
  dbPath: string;
  schemaVersion: number;
}

export interface IpcContract {
  'app:getInfo': { request: void; response: AppInfo };
  /** The open-database catalog with each entry's download state. */
  'catalog:list': { request: void; response: CatalogItem[] };
  /** Same rows as `catalog:list`; kept separate so the UI can poll downloads alone. */
  'downloads:list': { request: void; response: CatalogItem[] };
  /** Starts a background download; refused unless the licence was accepted. */
  'downloads:start': { request: { id: string; licenceAccepted: boolean }; response: CatalogItem };
  /** Aborts a running download, keeping partial files for a resume. */
  'downloads:cancel': { request: { id: string }; response: CatalogItem };
  /** Opens an entry's landing or licence page in the browser (main looks the URL up). */
  'catalog:openPage': { request: { id: string; which: 'landing' | 'licence' }; response: void };
  /** Shows an entry's downloaded files in the file manager. */
  'downloads:reveal': { request: { id: string }; response: void };
  /** Loads a downloaded FEDEFL mapping entry's files as mapping rules (in a worker). */
  'mapping:seedFedefl': { request: { id: string }; response: SeedRulesResult };

  // Import wizard (runs in a worker thread; one session at a time)
  /** Asks for a file with the Open dialog; `undefined` when cancelled. */
  'import:choose': { request: void; response: string | undefined };
  /**
   * Starts a session: detects the format and reads the file without storing anything. The
   * preview arrives as `import:done` (step `preview`). A session already open is closed.
   * `path` must come from `import:choose`, a finished download, or a test run.
   */
  'import:preview': {
    request: { path: string; catalogId?: string };
    response: { sessionId: string };
  };
  /** The open session, if any (the wizard resumes from it). */
  'import:state': { request: void; response: ImportSessionState | undefined };
  /** Classifies the file's elementary flows against a method (matched, suggested, unmatched). */
  'import:review': { request: { sessionId: string; methodId: number }; response: MappingReview };
  /** Flows the reviewed method characterises, by name or CAS (for choosing a target by hand). */
  'import:targets': {
    request: { sessionId: string; text: string; limit?: number };
    response: ReviewFlow[];
  };
  /**
   * What importing the session's file into `library` (by name) would replace there, by the same
   * rules the import applies. A library that doesn't exist yet replaces nothing.
   */
  'import:replacements': {
    request: { sessionId: string; library: string };
    response: ImportReplacements;
  };
  /** The file's database parameters that the database defines differently now. */
  'import:database-parameters': {
    request: { sessionId: string };
    response: DatabaseParameterConflict[];
  };
  /** Saves the mapping decisions as rules, then imports; the outcome arrives as `import:done`. */
  'import:commit': { request: ImportCommitRequest; response: void };
  /** Stops the session's work (a commit is rolled back) and closes it. */
  'import:cancel': { request: { sessionId: string }; response: void };

  // Import history
  'imports:list': { request: void; response: ImportHistoryItem[] };
  'imports:get': { request: { id: number }; response: ImportHistoryDetail };
  'imports:diagnostics': { request: DiagnosticsQuery; response: Page<DiagnosticRow> };

  /** Saves a blank Excel template (save dialog; `path` only in tests); `undefined` if cancelled. */
  'templates:save': {
    request: { kind: TemplateKind; path?: string };
    response: string | undefined;
  };

  // Database file
  /** Opens (or with `create`, creates) a database; `undefined` when the dialog was cancelled. */
  'db:open': { request: OpenDbRequest; response: AppInfo | undefined };
  /** Recently opened database files, newest first. */
  'db:recent': { request: void; response: string[] };

  // Libraries and reference data
  'library:list': { request: void; response: LibraryInfo[] };
  /** Creates an empty project library (unique, non-empty name). */
  'library:create': { request: { name: string; comment?: string }; response: LibraryInfo };
  /** Renames a library (unique, non-empty); setups that name it follow. */
  'library:rename': { request: { id: number; name: string }; response: LibraryInfo };
  /** What the other libraries use of this one. Read-only. */
  'library:dependents': { request: { id: number }; response: Dependents };
  /**
   * Deletes a library and everything in it; its import history rows stay. Refused while another
   * library's process or product stage links to it.
   */
  'library:delete': { request: { id: number }; response: void };
  /** Sets (or, without `method`, clears) a project library's default method and NW set. */
  'library:set-default-method': {
    request: { id: number; method?: MethodRef };
    response: LibraryInfo;
  };
  'units:list': { request: void; response: UnitInfo[] };
  /**
   * Which of these objects still exist, in order (the renderer drops unsaved drafts of objects an
   * import replaced). Read-only.
   */
  'data:exists': { request: { refs: ObjectRef[] }; response: boolean[] };

  // Processes
  'process:list': { request: ProcessQuery; response: Page<ProcessSummary> };
  /** Category types and categories of a library with process counts (explorer tree). */
  'process:categories': { request: { libraryId: number }; response: CategoryCount[] };
  'process:get': { request: { id: number }; response: ProcessDoc };
  /** Replaces an editable process, keeping its id. */
  'process:save': { request: { id: number; process: Process }; response: ProcessDoc };
  'process:create': { request: { libraryId: number; process: Process }; response: ProcessDoc };
  /** Copies a process (of any library) into a project library. */
  'process:copy': { request: { id: number; toLibraryId: number }; response: Copied<ProcessDoc> };
  /** What uses the process. Read-only. */
  'process:dependents': { request: { id: number }; response: Dependents };
  /** Refused while another process or a product stage links to it. */
  'process:delete': { request: { id: number }; response: void };

  /** Waste type names to suggest: the stored list and those in use. */
  'waste-types:list': { request: void; response: string[] };

  // Product stages
  'stage:list': { request: StageQuery; response: StageSummary[] };
  'stage:get': { request: { id: number }; response: StageDoc };
  'stage:save': { request: { id: number; stage: ProductStage }; response: StageDoc };
  'stage:create': { request: { libraryId: number; stage: ProductStage }; response: StageDoc };
  /** Copies a product stage (of any library) into a project library. */
  'stage:copy': { request: { id: number; toLibraryId: number }; response: Copied<StageDoc> };
  /** What uses the product stage. Read-only. */
  'stage:dependents': { request: { id: number }; response: Dependents };
  /** Refused while a process or another product stage links to it. */
  'stage:delete': { request: { id: number }; response: void };
  /** Which product names the project already uses: saving one is refused. Read-only. */
  'names:taken': { request: TakenNamesRequest; response: TakenName[] };

  // Methods
  'method:list': { request: void; response: MethodSummary[] };
  'method:get': { request: { id: number }; response: MethodInfo };
  'method:factors': {
    request: { id: number; impactCategory: string };
    response: MethodFactors;
  };
  /** Copies a method into a project under a name no method has yet; undoable. */
  'method:copy': {
    request: { id: number; toLibraryId: number; name: string };
    response: MethodInfo;
  };
  /** Deletes a project method; undoable. */
  'method:delete': { request: { id: number }; response: void };
  /** Adds a factor to a project method's impact category, or replaces `factorId`; undoable. */
  'method:save-factor': {
    request: {
      id: number;
      impactCategory: string;
      factor: MethodFactorInput;
      factorId?: number;
    };
    response: MethodFactors;
  };
  'method:delete-factor': {
    request: { id: number; impactCategory: string; factorId: number };
    response: MethodFactors;
  };

  // Calculation setups
  'setup:list': { request: { libraryId?: number }; response: SetupSummary[] };
  'setup:get': { request: { id: number }; response: SetupDoc };
  /** Saves a setup: replaces `id` (keeping it) or, without `id`, creates one in `libraryId`. */
  'setup:save': {
    request: { id?: number; libraryId: number; setup: CalculationSetup };
    response: SetupDoc;
  };
  'setup:delete': { request: { id: number }; response: void };

  // A library's own parameters, and the database's
  'parameters:get': { request: { libraryId: number }; response: ParametersDoc };
  'parameters:save': {
    request: { libraryId: number; parameters: Parameter[] };
    response: ParametersDoc;
  };
  /** What the parameters of a setup's sets are now. */
  'parameters:stored': { request: { refs: ParameterRef[] }; response: StoredParameterDto[] };
  'database-parameters:get': { request: void; response: DatabaseParametersDoc };
  /** Replaces the database parameters; undoable. */
  'database-parameters:save': {
    request: { parameters: Parameter[] };
    response: DatabaseParametersDoc;
  };

  // A project's goal and scope
  'goal-scope:get': { request: { libraryId: number }; response: GoalScopeDoc };
  /** Replaces a project's goal and scope (blank fields dropped); undoable. */
  'goal-scope:save': {
    request: { libraryId: number; fields: GoalScope };
    response: GoalScopeDoc;
  };
  // A project's interpretation
  'interpretation:get': { request: { libraryId: number }; response: InterpretationDoc };
  /** Replaces a project's interpretation (blank fields dropped); undoable. */
  'interpretation:save': {
    request: { libraryId: number; fields: Interpretation };
    response: InterpretationDoc;
  };

  // A project's libraries
  'project-libraries:get': { request: { libraryId: number }; response: ProjectLibrariesDoc };
  /** Replaces a project's library list (empty: back to the default); undoable. */
  'project-libraries:save': {
    request: { libraryId: number; libraryIds: number[] };
    response: ProjectLibrariesDoc;
  };

  // Search (FTS5)
  'search:processes': { request: { text: string; limit?: number }; response: ProcessSummary[] };
  'search:substances': {
    request: { text: string; compartment?: string; limit?: number };
    response: SubstanceSummary[];
  };
  /**
   * Process products, waste treatment and waste scenario outputs and product stages by name, for
   * technosphere lines, waste destinations, stage lines and setup products.
   */
  'search:products': {
    request: { text: string; limit?: number } & ProductFilter;
    response: ProductRef[];
  };
  /** Explorer search box: stages and processes, the library filter applied before the limit. */
  'search:explorer': {
    request: { text: string; libraryId?: number; limit?: number };
    response: ExplorerSearch;
  };
  /**
   * The names that link to nothing in the database (engine rule: trimmed, case-insensitive); with
   * `libraryId`, also the names only libraries outside its link order provide.
   */
  'search:resolve': {
    /** `materials`: look only among process products (a separated waste row). */
    request: { names: string[]; libraryId?: number; materials?: boolean };
    response: ResolveResult;
  };

  // App-level undo/redo of saved changes
  'edit:state': { request: void; response: EditState };
  'edit:undo': { request: void; response: EditChanged };
  'edit:redo': { request: void; response: EditChanged };

  // Calculation (runs in a worker thread)
  /** The default link-preference library list for a setup. */
  'calc:libraries': { request: { setup: CalculationSetup }; response: string[] };
  /** The input parameters the setup's products use, for its parameter sets; reads the whole model. */
  'calc:parameters': {
    request: { setup: CalculationSetup; libraries?: string[] };
    response: UsedParameterDto[];
  };
  /** Starts a calculation; progress and the outcome arrive as `calc:progress` / `calc:done`. */
  'calc:run': { request: CalcRequest; response: { calcId: string } };
  'calc:cancel': { request: { calcId: string }; response: void };

  // Results of a finished calculation (kept for the last few calculations)
  'results:table': { request: ResultTableQuery; response: ResultTable };
  'results:network': { request: NetworkQuery; response: NetworkDto };
  'results:tree': { request: TreeQuery; response: TreeDto };
  'results:export': { request: ExportRequest; response: ExportResult };
  /** Puts a chart's picture on the clipboard. */
  'chart:copy': { request: { png: Uint8Array }; response: void };
  /** Asks for a file and writes the chart as PNG or SVG, by the file's ending. */
  'chart:save': { request: SaveChartRequest; response: SaveChartResult };

  // AI assistant (main process only; the key never crosses IPC)
  'ai:status': { request: void; response: AiStatus };
  /** Changes enabled, provider or model; answers the new status (also sent as `ai:status`). */
  'ai:settings': { request: AiSettingsUpdate; response: AiStatus };
  /** Encrypts and stores a provider's key (refused when encryption isn't available). */
  'ai:setKey': { request: { provider: AiProviderId; key: string }; response: AiStatus };
  'ai:clearKey': { request: { provider: AiProviderId }; response: AiStatus };
  /** Tries the stored key with a call that uses no tokens; lists the models when it works. */
  'ai:testKey': { request: { provider: AiProviderId }; response: AiKeyTestResult };
  /** The provider's models (live when a key works, else the built-in list). */
  'ai:models': { request: { provider: AiProviderId }; response: AiModelInfo[] };
  /** Proposes mappings for wizard rows; valid proposals are attached to the session. */
  'ai:suggestMappings': { request: AiSuggestRequest; response: AiSuggestResult };
  /** Runs an assistant task (search, equivalents, map a method's gaps) to its answer. */
  'ai:ask': { request: AiAskRequest; response: AiAnswer };
  /** Stops the running task of a feature (its outcome is answered as `cancelled`). */
  'ai:cancel': { request: { feature: AiFeature }; response: void };
  /** Accepts (saves as a rule) or rejects an assistant mapping proposal. */
  'ai:decide': { request: AiDecideRequest; response: AiDecideResult };
  /** The audit log, newest first. */
  'ai:activity': { request: { offset?: number; limit?: number }; response: Page<AiActivityItem> };
  /** Token totals of the open database's runs. */
  'ai:usage': { request: void; response: AiUsageTotals };

  // Support: logs, crash dumps and the issue report (no data files)
  /** Versions and the data, log and crash-dump folders. */
  'support:info': { request: void; response: SupportInfo };
  /** Opens the logs folder in the file manager. */
  'support:openLogs': { request: void; response: void };
  /**
   * Zips logs and system info, plus crash dumps when asked (save dialog; `path` only in tests).
   */
  'support:saveReport': {
    request: { path?: string; includeCrashDumps?: boolean };
    response: SaveReportResult | undefined;
  };
  /** Writes a renderer error to the main log (validated and length-capped in main). */
  'log:renderer': { request: RendererLogEntry; response: void };
}

/** Messages pushed from main to the renderer (never invoked). */
export interface IpcEvents {
  'downloads:progress': DownloadProgress;
  /** Another database was opened: every screen reloads. */
  'db:changed': AppInfo;
  /** Saved data changed (a save, delete, undo or redo). */
  'edit:changed': EditChanged;
  'calc:progress': CalcProgress;
  'calc:done': CalcDone;
  /** A finished result is no longer kept: only the newest few are. */
  'calc:dropped': { calcId: string };
  'import:progress': ImportProgress;
  'import:done': ImportDone;
  /** Data changed outside the edit history (import, library rename or delete, rules). */
  'data:changed': DataChanged;
  /** The assistant's setup changed (key stored or cleared, enabled, model). */
  'ai:status': AiStatus;
  /** A step of a running assistant task. */
  'ai:progress': AiProgress;
}

export type Channel = keyof IpcContract;
export type IpcRequest<C extends Channel> = IpcContract[C]['request'];
export type IpcResponse<C extends Channel> = IpcContract[C]['response'];
/** Arguments after the channel name: none for `void` requests, otherwise one. */
export type IpcArgs<C extends Channel> = IpcRequest<C> extends void ? [] : [IpcRequest<C>];

// A Record keyed by Channel makes the compiler flag any channel missing here.
const CHANNEL_SET: Record<Channel, true> = {
  'app:getInfo': true,
  'catalog:list': true,
  'downloads:list': true,
  'downloads:start': true,
  'downloads:cancel': true,
  'catalog:openPage': true,
  'downloads:reveal': true,
  'mapping:seedFedefl': true,
  'import:choose': true,
  'import:preview': true,
  'import:state': true,
  'import:review': true,
  'import:targets': true,
  'import:replacements': true,
  'import:database-parameters': true,
  'import:commit': true,
  'import:cancel': true,
  'imports:list': true,
  'imports:get': true,
  'imports:diagnostics': true,
  'templates:save': true,
  'db:open': true,
  'db:recent': true,
  'library:list': true,
  'library:rename': true,
  'library:create': true,
  'library:delete': true,
  'library:dependents': true,
  'library:set-default-method': true,
  'units:list': true,
  'data:exists': true,
  'process:list': true,
  'process:categories': true,
  'process:get': true,
  'process:save': true,
  'process:create': true,
  'process:copy': true,
  'process:dependents': true,
  'process:delete': true,
  'waste-types:list': true,
  'stage:list': true,
  'stage:get': true,
  'stage:save': true,
  'stage:create': true,
  'stage:copy': true,
  'stage:dependents': true,
  'stage:delete': true,
  'names:taken': true,
  'method:list': true,
  'method:get': true,
  'method:factors': true,
  'method:copy': true,
  'method:delete': true,
  'method:save-factor': true,
  'method:delete-factor': true,
  'setup:list': true,
  'setup:get': true,
  'setup:save': true,
  'setup:delete': true,
  'parameters:get': true,
  'parameters:save': true,
  'parameters:stored': true,
  'database-parameters:get': true,
  'database-parameters:save': true,
  'project-libraries:get': true,
  'project-libraries:save': true,
  'goal-scope:get': true,
  'goal-scope:save': true,
  'interpretation:get': true,
  'interpretation:save': true,
  'search:processes': true,
  'search:substances': true,
  'search:products': true,
  'search:explorer': true,
  'search:resolve': true,
  'edit:state': true,
  'edit:undo': true,
  'edit:redo': true,
  'calc:libraries': true,
  'calc:parameters': true,
  'calc:run': true,
  'calc:cancel': true,
  'results:table': true,
  'results:network': true,
  'results:tree': true,
  'results:export': true,
  'chart:copy': true,
  'chart:save': true,
  'ai:status': true,
  'ai:settings': true,
  'ai:setKey': true,
  'ai:clearKey': true,
  'ai:testKey': true,
  'ai:models': true,
  'ai:suggestMappings': true,
  'ai:ask': true,
  'ai:cancel': true,
  'ai:decide': true,
  'ai:activity': true,
  'ai:usage': true,
  'support:info': true,
  'support:openLogs': true,
  'support:saveReport': true,
  'log:renderer': true,
};

export const CHANNELS = Object.keys(CHANNEL_SET) as Channel[];

export function isChannel(value: unknown): value is Channel {
  return typeof value === 'string' && Object.hasOwn(CHANNEL_SET, value);
}

export type IpcEvent = keyof IpcEvents;

const EVENT_SET: Record<IpcEvent, true> = {
  'downloads:progress': true,
  'db:changed': true,
  'edit:changed': true,
  'calc:progress': true,
  'calc:done': true,
  'calc:dropped': true,
  'import:progress': true,
  'import:done': true,
  'data:changed': true,
  'ai:status': true,
  'ai:progress': true,
};

export const EVENTS = Object.keys(EVENT_SET) as IpcEvent[];

export function isEvent(value: unknown): value is IpcEvent {
  return typeof value === 'string' && Object.hasOwn(EVENT_SET, value);
}

/** The switch main adds to the window's `additionalArguments` in unpackaged test runs only. */
export const TEST_MODE_ARG = '--lca-test-mode';

/** The API the preload exposes to the renderer as `window.lca`. */
export interface LcaBridge {
  invoke<C extends Channel>(channel: C, ...args: IpcArgs<C>): Promise<IpcResponse<C>>;
  /** Subscribes to a main-to-renderer event; returns the unsubscribe function. */
  on<E extends IpcEvent>(event: E, listener: (payload: IpcEvents[E]) => void): () => void;
  /**
   * True only in unpackaged test runs (`FLOWTALLY_USER_DATA` set), never in a packaged build.
   * Gates test-only hooks such as the render-error probe.
   */
  readonly testMode: boolean;
}
