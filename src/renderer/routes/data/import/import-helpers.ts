/** Pure logic of the import wizard: labels, step choice, decisions, destination rules. */
import type {
  ImportCommitRequest,
  ImportDestination,
  ImportPreview,
  ImportReplacements,
  ImportSessionState,
  LibraryInfo,
  LibraryKind,
  ReviewDecision,
  ReviewFlow,
  ReviewGroup,
  ReviewRow,
} from '../../../../shared/dto';

export type WizardStep = 'file' | 'preview' | 'mapping' | 'destination' | 'done';

export const WIZARD_STEPS: readonly { id: WizardStep; label: string }[] = [
  { id: 'file', label: 'File' },
  { id: 'preview', label: 'Preview' },
  { id: 'mapping', label: 'Flow mapping' },
  { id: 'destination', label: 'Destination' },
  { id: 'done', label: 'Import' },
];

const COUNT_LABELS: Record<string, string> = {
  process: 'Processes',
  method: 'Methods',
  flow: 'Elementary flows',
  substance: 'Substances',
  unit: 'Units',
  quantity: 'Quantities',
  productStage: 'Product stages',
  calculationSetup: 'Calculation setups',
  parameters: 'Parameters',
  wasteType: 'Waste types',
};

/** A readable name for a record-count key; unknown keys are shown as they are. */
export function countLabel(key: string): string {
  return COUNT_LABELS[key] ?? key;
}

/** Singular nouns for lower-case running text ("3 elementary flows, 1 process"). */
const COUNT_NOUNS: Record<string, readonly [string, string]> = {
  process: ['process', 'processes'],
  method: ['method', 'methods'],
  flow: ['elementary flow', 'elementary flows'],
  substance: ['substance', 'substances'],
  unit: ['unit', 'units'],
  quantity: ['quantity', 'quantities'],
  productStage: ['product stage', 'product stages'],
  calculationSetup: ['calculation setup', 'calculation setups'],
  parameters: ['parameter', 'parameters'],
  wasteType: ['waste type', 'waste types'],
};

/** "1 process", "3 elementary flows"; unknown keys are shown as they are. */
export function countPhrase(key: string, n: number): string {
  const noun = COUNT_NOUNS[key];
  const text = n.toLocaleString('en-US');
  return noun ? `${text} ${n === 1 ? noun[0] : noun[1]}` : `${text} ${key}`;
}

/** Package facts (`ImportSummary.details`) by their key. */
const DETAIL_LABELS: Record<string, string> = {
  schemaVersion: 'Schema version',
  client: 'Exported by',
  ilcdVersion: 'ILCD version',
  dataSet: 'Data set',
  datasets: 'Data sets',
  namespace: 'Namespace',
  frontEnd: 'Source',
  elementarySheet: 'Elementary flows sheet',
  unitgroup: 'Unit groups',
  flowproperty: 'Flow properties',
  flow: 'Flows',
  process: 'Processes',
  lciamethod: 'LCIA methods',
};

/** A readable label for a package fact; unknown keys are shown as they are. */
export function detailLabel(key: string): string {
  return DETAIL_LABELS[key] ?? key;
}

/** Non-zero counts with labels: the known keys first, then the rest alphabetically. */
export function countEntries(
  counts: Readonly<Record<string, number | undefined>>,
): { key: string; label: string; count: number }[] {
  const known = Object.keys(COUNT_LABELS);
  const keys = Object.keys(counts).filter((k) => (counts[k] ?? 0) > 0);
  keys.sort((a, b) => {
    const ia = known.indexOf(a);
    const ib = known.indexOf(b);
    return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib) || a.localeCompare(b);
  });
  return keys.map((key) => ({ key, label: countLabel(key), count: counts[key] ?? 0 }));
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = bytes / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 100 ? v.toFixed(0) : v.toFixed(1)} ${units[i]}`;
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(1)} s`;
  return `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`;
}

/** The format line: the importer's label, flagged when the detection was only likely. */
export function formatText(preview: Pick<ImportPreview, 'formatLabel' | 'confidence'>): string {
  return preview.confidence === 'likely'
    ? `${preview.formatLabel} (detected as likely)`
    : preview.formatLabel;
}

/** The step to show for a session: reading shows the preview; a ready session shows the remembered step. */
export function stepForSession(
  session: Pick<ImportSessionState, 'phase'> | undefined,
  remembered?: WizardStep,
): WizardStep {
  if (!session) return 'file';
  switch (session.phase) {
    case 'reading':
      return 'preview';
    case 'ready':
    case 'reviewing':
      return remembered === 'mapping' || remembered === 'destination' ? remembered : 'preview';
    default:
      return 'done';
  }
}

/** Where Next goes from the preview. */
export function stepAfterPreview(preview: Pick<ImportPreview, 'flows'>): WizardStep {
  return preview.flows > 0 ? 'mapping' : 'destination';
}

/** Where Back goes from the destination. */
export function stepBeforeDestination(preview: Pick<ImportPreview, 'flows'>): WizardStep {
  return preview.flows > 0 ? 'mapping' : 'preview';
}

// ---- Flow mapping ------------------------------------------------------------------------------

export const REVIEW_GROUPS: readonly { id: ReviewGroup; label: string }[] = [
  { id: 'suggested', label: 'Suggested' },
  { id: 'unmatched', label: 'Unmatched' },
  { id: 'matched', label: 'Matched' },
];

/** The first tab worth showing: suggestions, else unmatched flows, else matched. */
export function defaultGroup(counts: Readonly<Record<ReviewGroup, number>>): ReviewGroup {
  if (counts.suggested > 0) return 'suggested';
  if (counts.unmatched > 0) return 'unmatched';
  return 'matched';
}

/** The text of a matched row's badge. */
export function ruleBadgeText(row: Pick<ReviewRow, 'via' | 'ruleOrigin'>): string {
  const origin = row.ruleOrigin ?? 'rule';
  switch (row.via) {
    case 'same':
      return 'same flow';
    case 'uuid':
      return 'same UUID';
    case 'rule':
      return `rule · ${origin}`;
    case 'hub':
      return `via FEDEFL · ${origin}`;
    default:
      return '';
  }
}

export function flowLabel(f: Pick<ReviewFlow, 'name' | 'context'>): string {
  return f.context ? `${f.name} (${f.context})` : f.name;
}

/** Rows of one group whose source name contains the text (case-insensitive). */
export function filterRows(
  rows: readonly ReviewRow[],
  group: ReviewGroup,
  text: string,
): ReviewRow[] {
  const q = text.trim().toLowerCase();
  return rows.filter(
    (r) => r.group === group && (q === '' || r.source.name.toLowerCase().includes(q)),
  );
}

/** Adds or replaces the decision for its row. */
export function applyDecision(
  decisions: readonly ReviewDecision[],
  decision: ReviewDecision,
): ReviewDecision[] {
  return [...decisions.filter((d) => d.key !== decision.key), decision];
}

export function undoDecision(decisions: readonly ReviewDecision[], key: string): ReviewDecision[] {
  return decisions.filter((d) => d.key !== key);
}

export function decisionFor(
  decisions: readonly ReviewDecision[],
  key: string,
): ReviewDecision | undefined {
  return decisions.find((d) => d.key === key);
}

/** An accept decision (the row's proposal unless a target is given) or a rejection. */
export function makeDecision(
  key: string,
  action: 'accept' | 'reject',
  target?: ReviewFlow,
  factor?: number,
): ReviewDecision {
  return {
    key,
    action,
    ...(target !== undefined && { target }),
    ...(factor !== undefined && { factor }),
  };
}

/** Accepts the proposal of every suggested row that has no decision yet. */
export function acceptAllSuggestions(
  rows: readonly ReviewRow[],
  decisions: readonly ReviewDecision[],
): ReviewDecision[] {
  const decided = new Set(decisions.map((d) => d.key));
  const added = rows
    .filter((r) => r.group === 'suggested' && !decided.has(r.key))
    .map((r) => makeDecision(r.key, 'accept'));
  return [...decisions, ...added];
}

/** The target a decision leads to, for display; undefined for rejections. */
export function decisionTarget(row: ReviewRow, d: ReviewDecision): ReviewFlow | undefined {
  if (d.action === 'reject') return undefined;
  return d.target ?? row.proposal?.target;
}

/** Parses a factor field: blank = undefined (main converts units); invalid = null. */
export function parseFactor(text: string): number | undefined | null {
  const t = text.trim();
  if (t === '') return undefined;
  const n = Number(t.replace(',', '.'));
  return Number.isFinite(n) && n > 0 ? n : null;
}

// ---- AI suggestions ----------------------------------------------------------------------------

/** Most flows one suggestion run takes. */
export const AI_SUGGEST_LIMIT = 25;

/** Keys of the unmatched rows to ask the assistant about: in row order (most used first). */
export function aiSuggestKeys(rows: readonly ReviewRow[], limit = AI_SUGGEST_LIMIT): string[] {
  return rows
    .filter((r) => r.group === 'unmatched')
    .slice(0, Math.max(0, limit))
    .map((r) => r.key);
}

/** True when the row's proposal came from the assistant. */
export function isAiProposal(row: Pick<ReviewRow, 'proposal'>): boolean {
  return row.proposal?.origin === 'ai';
}

export interface AiProposalDetails {
  confidencePct?: number;
  proxy: boolean;
  factorText?: string;
  unitChange?: string;
  contextChange?: string;
}

/** What to show next to an assistant proposal besides its target. */
export function aiProposalDetails(row: Pick<ReviewRow, 'source' | 'proposal'>): AiProposalDetails {
  const p = row.proposal;
  if (!p) return { proxy: false };
  const out: AiProposalDetails = { proxy: p.condition === '~' };
  if (p.confidence !== undefined) out.confidencePct = Math.round(p.confidence * 100);
  if (p.factor !== 1 && Number.isFinite(p.factor)) out.factorText = `× ${p.factor}`;
  if (p.target.unit !== row.source.unit) out.unitChange = `${row.source.unit} → ${p.target.unit}`;
  // Lists word contexts differently; only a change within one list says something.
  if (p.target.list === row.source.list && p.target.context !== row.source.context)
    out.contextChange = `${row.source.context} → ${p.target.context}`;
  return out;
}

// ---- Destination -------------------------------------------------------------------------------

export interface DestinationChoice {
  mode: 'new' | 'existing';
  /** New library: its name. */
  name: string;
  kind: LibraryKind;
  /** Existing library: its name. */
  library: string;
}

export function defaultDestination(
  preview: Pick<ImportPreview, 'library'>,
  libraries: readonly LibraryInfo[],
): DestinationChoice {
  const exists = libraries.some((l) => l.name === preview.library.name);
  return {
    mode: exists ? 'existing' : 'new',
    name: preview.library.name,
    kind: preview.library.kind,
    library: exists ? preview.library.name : (libraries[0]?.name ?? ''),
  };
}

export interface ResolvedDestination {
  /** What to send; undefined while the choice is incomplete. */
  destination?: ImportDestination;
  existing?: LibraryInfo;
}

export function resolveDestination(
  preview: Pick<ImportPreview, 'library'>,
  libraries: readonly LibraryInfo[],
  choice: DestinationChoice,
): ResolvedDestination {
  let name: string;
  let kind: LibraryKind;
  if (choice.mode === 'existing') {
    name = choice.library;
    kind = preview.library.kind;
  } else {
    name = choice.name.trim();
    kind = choice.kind;
  }
  if (name === '') return {};
  const existing = libraries.find((l) => l.name === name);
  const destination: ImportDestination = existing
    ? { name: existing.name, kind: existing.kind }
    : { name, kind };
  return { destination, ...(existing && { existing }) };
}

/** What the Destination step says about replacements. */
export interface ReplacementNotice {
  /** `replace`: something already in the library is replaced; `none`: nothing is. */
  tone: 'replace' | 'none';
  /** Before the library's name. */
  lead: string;
  /** After the library's name. */
  rest: string;
  /** One line per kind and match rule, with the first names. */
  items: string[];
  footer?: string;
}

function groupPhrase(g: ImportReplacements['groups'][number]): string {
  const what = countPhrase(g.kind, g.count);
  const how =
    g.kind === 'process'
      ? g.by === 'identifier'
        ? ' with the same identifier'
        : ' matched by name'
      : g.kind === 'productStage'
        ? ' with the same first product'
        : '';
  const more = g.count > g.names.length ? ', …' : '';
  return `${what}${how} (${g.names.join(', ')}${more})`;
}

/** The notice for an existing destination; undefined for a new library. */
export function replacementNotice(
  r: Pick<ImportReplacements, 'exists' | 'groups' | 'total'> | undefined,
  /** Database parameters are asked about too, so "everything is added" would be wrong. */
  asksAboutParameters = false,
): ReplacementNotice | undefined {
  if (!r || !r.exists) return undefined;
  if (r.total === 0) {
    return {
      tone: 'none',
      lead: 'Nothing in ',
      rest: asksAboutParameters
        ? ' is replaced.'
        : ' is replaced; everything in the file is added.',
      items: [],
    };
  }
  return {
    tone: 'replace',
    lead: 'Importing into ',
    rest: ` replaces ${r.total === 1 ? '1 item' : `${r.total.toLocaleString('en-US')} items`} already there:`,
    items: r.groups.map(groupPhrase),
    footer: "The rest is added. An import can't be undone.",
  };
}

/** Rows of a stored-counts table: the label, the count and how many of them replaced others. */
export function storedRows(
  counts: Readonly<Record<string, number | undefined>>,
  replaced: Readonly<Record<string, number | undefined>> = {},
): { key: string; label: string; count: number; replaced: number }[] {
  return countEntries(counts).map((c) => ({ ...c, replaced: replaced[c.key] ?? 0 }));
}

export function buildCommitRequest(
  sessionId: string,
  destination: ImportDestination,
  decisions: readonly ReviewDecision[],
  replaceParameters: readonly string[] = [],
): ImportCommitRequest {
  return {
    sessionId,
    library: destination,
    decisions: [...decisions],
    ...(replaceParameters.length > 0 && { replaceDatabaseParameters: [...replaceParameters] }),
  };
}

/** Counts per diagnostic code with the severity seen in the kept diagnostics. */
export function codeRows(
  counts: Readonly<Record<string, number | undefined>>,
  diagnostics: readonly { code: string; severity: string }[],
): { code: string; severity: string; count: number }[] {
  const sev = new Map<string, string>();
  for (const d of diagnostics) if (!sev.has(d.code)) sev.set(d.code, d.severity);
  return Object.entries(counts)
    .filter(([, n]) => (n ?? 0) > 0)
    .map(([code, n]) => ({ code, severity: sev.get(code) ?? 'info', count: n ?? 0 }))
    .sort((a, b) => b.count - a.count || a.code.localeCompare(b.code));
}

/** A preset path resumes the session only while it is still working on that same file. */
export function shouldStartPreset(
  session: Pick<ImportSessionState, 'path' | 'phase'> | undefined,
  presetPath: string,
): boolean {
  if (!session || session.path !== presetPath) return true;
  return !(
    session.phase === 'reading' ||
    session.phase === 'ready' ||
    session.phase === 'reviewing' ||
    session.phase === 'saving'
  );
}
