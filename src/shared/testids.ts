/**
 * Stable `data-testid` values shared by the renderer and the Playwright e2e tests.
 * Change them here only, so UI and tests stay in step.
 */
export const ROUTES = [
  { path: 'explorer', label: 'Explorer' },
  { path: 'methods', label: 'Methods' },
  { path: 'calculations', label: 'Calculations' },
  { path: 'results', label: 'Results' },
  { path: 'data', label: 'Data' },
  { path: 'assistant', label: 'Assistant' },
] as const;

export type RoutePath = (typeof ROUTES)[number]['path'];

/** One product line of a pre-filled new setup (1 unit of `product`). */
export interface PrefillProduct {
  product: string;
  /** The library holding the product. */
  project: string;
  unit: string;
}

/**
 * A new setup's product lines: one from an item's Analyze action, or one per item of
 * an Explorer selection from Compare.
 */
export interface SetupPrefill {
  calculation: 'analyze' | 'compare';
  products: readonly PrefillProduct[];
}

/** Deep links inside the app (HashRouter paths). */
export const LINKS = {
  process: (id: number) => `/explorer/process/${id}`,
  newProcess: (libraryId: number) => `/explorer/process/new?library=${libraryId}`,
  stage: (id: number) => `/explorer/stage/${id}`,
  newStage: (libraryId: number, stageType: string) =>
    `/explorer/stage/new?library=${libraryId}&type=${encodeURIComponent(stageType)}`,
  parameters: (libraryId: number) => `/explorer/parameters/${libraryId}`,
  databaseParameters: () => '/explorer/database-parameters',
  goalScope: (libraryId: number) => `/explorer/goal-scope/${libraryId}`,
  projectLibraries: (libraryId: number) => `/explorer/project-libraries/${libraryId}`,
  interpretation: (libraryId: number) => `/explorer/interpretation/${libraryId}`,
  method: (id: number) => `/methods/${id}`,
  setup: (id: number) => `/calculations/setup/${id}`,
  /**
   * A new setup in a project library; from Analyze or Compare, pre-filled with 1 unit of each
   * product (repeated `product`, `project` and `unit` parameters, in line order).
   */
  newSetup: (libraryId: number | undefined, prefill?: SetupPrefill) => {
    const q = new URLSearchParams();
    if (libraryId !== undefined) q.set('library', String(libraryId));
    if (prefill?.calculation === 'compare') q.set('calc', 'compare');
    for (const p of prefill?.products ?? []) {
      q.append('product', p.product);
      q.append('project', p.project);
      q.append('unit', p.unit);
    }
    const s = q.toString();
    return s ? `/calculations/setup/new?${s}` : '/calculations/setup/new';
  },
  result: (calcId: string) => `/results/${calcId}`,
  catalog: () => '/data/catalog',
  /** The import wizard, optionally with a file preset (a finished download) or a catalog entry. */
  importWizard: (preset: { path?: string; catalogId?: string } = {}) => {
    const q = new URLSearchParams();
    if (preset.path !== undefined) q.set('path', preset.path);
    if (preset.catalogId !== undefined) q.set('catalog', preset.catalogId);
    const s = q.toString();
    return s ? `/data/import?${s}` : '/data/import';
  },
  importHistory: () => '/data/history',
  importRecord: (id: number) => `/data/history/${id}`,
  libraries: () => '/data/libraries',
  settings: () => '/settings',
  /** The assistant, optionally on a tab or asking for equivalents of a process. */
  assistant: (opts: { tab?: AssistantTab; equivalentOf?: number } = {}) => {
    const q = new URLSearchParams();
    if (opts.tab !== undefined) q.set('tab', opts.tab);
    if (opts.equivalentOf !== undefined) q.set('equivalentOf', String(opts.equivalentOf));
    const s = q.toString();
    return s ? `/assistant?${s}` : '/assistant';
  },
} as const;

/** Tabs of the Assistant screen (`/assistant?tab=<tab>`). */
export const ASSISTANT_TABS = [
  { path: 'search', label: 'Search' },
  { path: 'equivalents', label: 'Equivalents' },
  { path: 'map-gaps', label: 'Map a method' },
  { path: 'activity', label: 'Activity' },
] as const;

export type AssistantTab = (typeof ASSISTANT_TABS)[number]['path'];

/** Tabs of the Data screen (`/data/<tab>`). */
export const DATA_TABS = [
  { path: 'catalog', label: 'Catalog' },
  { path: 'import', label: 'Import' },
  { path: 'history', label: 'History' },
  { path: 'libraries', label: 'Libraries' },
] as const;

export type DataTab = (typeof DATA_TABS)[number]['path'];

export const TEST_IDS = {
  // Shell
  nav: 'nav',
  navItem: (route: RoutePath) => `nav-${route}`,
  routeTitle: 'route-title',
  statusBar: 'status-bar',
  statusDbPath: 'status-db-path',
  statusSchema: 'status-schema',
  topBar: 'top-bar',
  openDb: 'open-db',
  newDb: 'new-db',
  recentDb: 'recent-db',
  undo: 'undo',
  redo: 'redo',
  themeToggle: 'theme-toggle',
  toast: 'toast',
  toastError: 'toast-error',
  emptyState: 'empty-state',
  screenError: 'screen-error',

  // Explorer
  explorerTree: 'explorer-tree',
  treeItem: 'tree-item',
  explorerSearch: 'explorer-search',
  searchResult: 'search-result',
  libraryFilter: 'library-filter',
  categoryTypeFilter: 'category-type-filter',
  newProcess: 'new-process',
  newStage: 'new-stage',
  copyItem: 'copy-item',
  usedBy: 'used-by',
  usedByList: 'used-by-list',
  deleteItem: 'delete-item',
  /** What Delete shows, in the Explorer and on the Libraries page. */
  deleteRefused: 'delete-refused',
  deleteSetups: 'delete-setups',
  deleteConfirm: 'delete-confirm',
  /** Compare (n) of the Explorer selection, and its Clear selection. */
  compareSelected: 'compare-selected',
  clearSelection: 'clear-selection',
  methodList: 'method-list',
  methodItem: 'method-item',

  // Process editor
  processEditor: 'process-editor',
  processName: 'process-name',
  readOnlyBanner: 'read-only-banner',
  copyToProject: 'copy-to-project',
  saveProcess: 'save-process',
  revert: 'revert',
  restoredDraft: 'restored-draft',
  discardDraft: 'discard-draft',
  staleDraft: 'stale-draft',
  section: (section: string) => `section-${section}`,
  exchangeRow: 'exchange-row',
  exchangeName: 'exchange-name',
  exchangeAmount: 'exchange-amount',
  exchangeUnit: 'exchange-unit',
  addRow: 'add-row',
  removeRow: 'remove-row',
  fieldError: 'field-error',
  /** A non-blocking hint under a field, such as a name that links to nothing. */
  fieldHint: 'field-hint',
  allocationSum: 'allocation-sum',
  parametersEditor: 'parameters-editor',
  saveParameters: 'save-parameters',
  databaseParametersEditor: 'database-parameters-editor',
  editDatabaseParameters: 'edit-database-parameters',

  // Projects and their goal and scope
  newProject: 'new-project',
  newProjectName: 'new-project-name',
  newProjectCreate: 'new-project-create',
  goalScopeEditor: 'goal-scope-editor',
  saveGoalScope: 'save-goal-scope',
  // A project's interpretation
  interpretationEditor: 'interpretation-editor',
  saveInterpretation: 'save-interpretation',
  // A project's libraries
  projectLibrariesEditor: 'project-libraries-editor',
  saveProjectLibraries: 'save-project-libraries',
  libraryOrder: 'library-order',

  // Product stages
  stageEditor: 'stage-editor',
  saveStage: 'save-stage',
  percentSum: 'percent-sum',

  // Calculation setup
  setupList: 'setup-list',
  setupItem: 'setup-item',
  setupEditor: 'setup-editor',
  setupName: 'setup-name',
  setupMethod: 'setup-method',
  /** The note under the method list when a stored name matches several libraries. */
  setupMethodAmbiguous: 'setup-method-ambiguous',
  setupNwSet: 'setup-nw-set',
  saveSetup: 'save-setup',
  calculate: 'calculate',
  /** The setup editor's parameter sets. */
  parameterSets: 'parameter-sets',
  parameterSetRow: 'parameter-set-row',
  addSetParameter: 'add-set-parameter',
  addParameterSet: 'add-parameter-set',
  parameterPicker: 'parameter-picker',
  addChosenParameters: 'add-chosen-parameters',
  /** Analyze in the process and stage editors. */
  analyze: 'analyze',
  makeDefaultMethod: 'make-default-method',
  defaultMethodNote: 'default-method-note',
  cancelCalc: 'cancel-calc',
  calcProgress: 'calc-progress',

  // Results (agents D and H)
  resultView: 'result-view',
  resultTab: (tab: string) => `result-tab-${tab}`,
  singleScore: 'single-score',
  resultTable: 'result-table',
  resultRow: 'result-row',
  compartmentFilter: 'compartment-filter',
  inventoryIndicator: 'inventory-indicator',
  inventoryCategory: 'inventory-category',
  inventoryColumn: 'inventory-column',
  inventoryCutoff: 'inventory-cutoff',
  inventoryHidden: 'inventory-hidden',
  checksTab: 'checks-tab',
  untypedMaterials: 'untyped-materials',
  exportXlsx: 'export-xlsx',
  exportCsv: 'export-csv',
  calcDiagnostics: 'calc-diagnostics',
  chart: (name: string) => `chart-${name}`,
  chartCopy: 'chart-copy',
  chartSave: 'chart-save',
  chartCategory: 'chart-category',
  chartBar: 'chart-bar',
  chartTotal: 'chart-total',
  contributionColumn: 'contribution-column',
  contributionCutoff: 'contribution-cutoff',
  contributionHidden: 'contribution-hidden',
  contributionShowChart: 'contribution-show-chart',
  contributionTree: 'contribution-tree',
  treeNode: 'tree-node',
  networkGraph: 'network-graph',
  networkNode: 'network-node',
  networkHidden: 'network-hidden',
  cutoff: 'cutoff',
  indicatorSelect: 'indicator-select',
  indicatorCategory: 'indicator-category',
  perImpactCategory: 'per-impact-category',
  resultDetails: 'result-details',
  /** Results page: one calculation of this session. */
  resultRun: 'result-run',
  calculateAgain: 'calculate-again',

  // Data screen
  dataTab: (tab: DataTab) => `data-tab-${tab}`,

  // Catalog; cards carry `data-catalog-id`
  catalogCard: 'catalog-card',
  catalogStatus: 'catalog-status',
  catalogProgress: 'catalog-progress',
  catalogDownload: 'catalog-download',
  catalogCancel: 'catalog-cancel',
  catalogRetry: 'catalog-retry',
  catalogImport: 'catalog-import',
  catalogOpenPage: 'catalog-open-page',
  catalogImportFile: 'catalog-import-file',
  catalogLoadRules: 'catalog-load-rules',
  licenceDialog: 'licence-dialog',
  licenceAccept: 'licence-accept',
  licenceConfirm: 'licence-confirm',

  // Import wizard
  importWizard: 'import-wizard',
  importStep: (step: string) => `import-step-${step}`,
  importChooseFile: 'import-choose-file',
  importFilePath: 'import-file-path',
  importProgress: 'import-progress',
  importCancel: 'import-cancel',
  importFormat: 'import-format',
  importCounts: 'import-counts',
  importStoredCounts: 'import-stored-counts',
  importTruncated: 'import-truncated',
  importBlocker: 'import-blocker',
  importNext: 'import-next',
  importBack: 'import-back',
  /** The setup editor's "Map flows when calculating". */
  flowMapping: 'flow-mapping',
  mappingMethod: 'mapping-method',
  mappingSkip: 'mapping-skip',
  mappingGroup: (group: string) => `mapping-group-${group}`,
  mappingCount: (group: string) => `mapping-count-${group}`,
  mappingRow: 'mapping-row',
  mappingAccept: 'mapping-accept',
  mappingReject: 'mapping-reject',
  mappingChoose: 'mapping-choose',
  mappingTargetSearch: 'mapping-target-search',
  mappingTargetOption: 'mapping-target-option',
  mappingRuleBadge: 'mapping-rule-badge',
  destinationNew: 'destination-new',
  destinationExisting: 'destination-existing',
  destinationName: 'destination-name',
  destinationLibrary: 'destination-library',
  destinationWarning: 'destination-warning',
  /** The Skip / Replace table of database parameters. */
  importParameters: 'import-parameters',
  importParametersKept: 'import-parameters-kept',
  importConfirm: 'import-confirm',
  importDone: 'import-done',
  importOpenLibrary: 'import-open-library',
  importOpenHistory: 'import-open-history',
  saveTemplate: (kind: string) => `save-template-${kind}`,

  // History and libraries
  historyList: 'history-list',
  historyItem: 'history-item',
  historyDetail: 'history-detail',
  historyTruncated: 'history-truncated',
  diagnosticsView: 'diagnostics-view',
  diagnosticRow: 'diagnostic-row',
  diagnosticsFilter: 'diagnostics-filter',
  librariesTable: 'libraries-table',
  libraryRow: 'library-row',
  libraryRename: 'library-rename',
  libraryRenameInput: 'library-rename-input',
  libraryRenameSave: 'library-rename-save',
  libraryDelete: 'library-delete',

  // AI assistant: settings, assistant, wizard
  settingsLink: 'settings-link',
  settingsPage: 'settings-page',
  aiEnabled: 'ai-enabled',
  aiProvider: 'ai-provider',
  aiKeyInput: 'ai-key-input',
  aiKeySave: 'ai-key-save',
  aiKeyTest: 'ai-key-test',
  aiKeyClear: 'ai-key-clear',
  aiKeyStatus: 'ai-key-status',
  aiModel: 'ai-model',
  aiUsageTotals: 'ai-usage-totals',
  assistantPage: 'assistant-page',
  assistantTab: (tab: AssistantTab) => `assistant-tab-${tab}`,
  assistantSetup: 'assistant-setup',
  assistantQuery: 'assistant-query',
  assistantAsk: 'assistant-ask',
  assistantCancel: 'assistant-cancel',
  assistantProgress: 'assistant-progress',
  assistantAnswer: 'assistant-answer',
  assistantProcessLink: 'assistant-process-link',
  assistantError: 'assistant-error',
  assistantUsage: 'assistant-usage',
  assistantMethod: 'assistant-method',
  assistantLibrary: 'assistant-library',
  assistantProposal: 'assistant-proposal',
  assistantProposalAccept: 'assistant-proposal-accept',
  assistantProposalReject: 'assistant-proposal-reject',
  activityList: 'activity-list',
  activityItem: 'activity-item',
  findEquivalents: 'find-equivalents',
  mappingSuggest: 'mapping-suggest',
  mappingSuggestAll: 'mapping-suggest-all',
  mappingAiBadge: 'mapping-ai-badge',
  mappingAiRationale: 'mapping-ai-rationale',
  mappingAiProgress: 'mapping-ai-progress',
  mappingAiCancel: 'mapping-ai-cancel',
  mappingAiError: 'mapping-ai-error',
  mappingAiUsage: 'mapping-ai-usage',

  // Support: Settings → About & support
  aboutSection: 'about-section',
  aboutVersion: 'about-version',
  aboutLogsDir: 'about-logs-dir',
  supportOpenLogs: 'support-open-logs',
  supportSaveReport: 'support-save-report',
  supportIncludeDumps: 'support-include-dumps',
  supportReportStatus: 'support-report-status',
} as const;
