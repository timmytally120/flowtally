import { FEDEFL_LIST } from './descriptors';
import {
  FEDEFL_MAPPING_COLUMNS,
  MATCH_CONDITIONS,
  type FlowMappingRow,
  type MappingRule,
  type MatchCondition,
  type RuleOrigin,
  type RuleStatus,
} from './types';

/** Parses RFC 4180 CSV (quoted fields, doubled quotes, CRLF or LF). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  const s = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (quoted) {
      if (c === '"') {
        if (s[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += c;
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => !(r.length === 1 && r[0] === ''));
}

function csvField(v: string | number | undefined): string {
  const s = v === undefined ? '' : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export interface FedeflParseOptions {
  /** Recorded in each rule's origin as `fedefl:<file>` (or `csv:<file>` when `origin` is `csv`). */
  readonly file: string;
  readonly origin?: 'fedefl' | 'csv';
  /** The list the targets belong to (FEDEFL files map into FEDEFL). */
  readonly targetListName?: string;
  /**
   * Status of the rows. Default: a row with a Verifier is `accepted`; so is an exact (`=`) row of
   * a FEDEFL file (USEPA publishes them as the curated mapping, most without a Verifier entry).
   * Everything else (unverified `>`, `<`, `~` rows, unverified rows of other CSVs) is `proposed`.
   */
  readonly status?: RuleStatus;
}

export interface FedeflParseResult {
  readonly rules: MappingRule[];
  /** Rows skipped, with the reason (1-based line numbers). */
  readonly skipped: { line: number; reason: string }[];
}

/**
 * Reads a FEDEFL flow-mapping file: the 14 columns, by header name, in any order.
 * Rows without a source or target name, or with a non-numeric factor, are skipped.
 */
export function parseFedeflMapping(text: string, opts: FedeflParseOptions): FedeflParseResult {
  const [header, ...data] = parseCsv(text);
  if (!header) return { rules: [], skipped: [] };
  const col = new Map(header.map((h, i) => [h.trim(), i]));
  const missing = ['SourceFlowName', 'TargetFlowName'].filter((c) => !col.has(c));
  if (missing.length > 0)
    throw new Error(`Not a FEDEFL mapping file: no ${missing.join(', ')} column`);
  const origin: RuleOrigin = `${opts.origin ?? 'fedefl'}:${opts.file}`;
  const rules: MappingRule[] = [];
  const skipped: { line: number; reason: string }[] = [];
  data.forEach((r, i) => {
    const get = (name: (typeof FEDEFL_MAPPING_COLUMNS)[number]) => {
      const idx = col.get(name);
      const v = idx === undefined ? undefined : r[idx]?.trim();
      return v === '' ? undefined : v;
    };
    const line = i + 2;
    const sourceName = get('SourceFlowName');
    const targetName = get('TargetFlowName');
    if (!sourceName || !targetName)
      return skipped.push({ line, reason: 'no source or target name' });
    const rawFactor = get('ConversionFactor');
    const factor = rawFactor === undefined ? 1 : Number(rawFactor);
    if (!Number.isFinite(factor) || factor <= 0) {
      return skipped.push({ line, reason: `bad conversion factor "${rawFactor}"` });
    }
    const condition = (get('MatchCondition') ?? '=') as MatchCondition;
    const verifier = get('Verifier');
    const row: FlowMappingRow = {
      sourceListName: get('SourceListName') ?? 'unknown',
      sourceFlowName: sourceName,
      ...(get('SourceFlowUUID') !== undefined && { sourceFlowUuid: get('SourceFlowUUID')! }),
      sourceFlowContext: get('SourceFlowContext') ?? '',
      ...(get('SourceUnit') !== undefined && { sourceUnit: get('SourceUnit')! }),
      matchCondition: MATCH_CONDITIONS.includes(condition) ? condition : '~',
      conversionFactor: factor,
      targetFlowName: targetName,
      ...(get('TargetFlowUUID') !== undefined && { targetFlowUuid: get('TargetFlowUUID')! }),
      targetFlowContext: get('TargetFlowContext') ?? '',
      ...(get('TargetUnit') !== undefined && { targetUnit: get('TargetUnit')! }),
      ...(get('Mapper') !== undefined && { mapper: get('Mapper')! }),
      ...(verifier !== undefined && { verifier }),
      ...(get('LastUpdated') !== undefined && { lastUpdated: get('LastUpdated')! }),
    };
    rules.push({
      ...row,
      targetListName: opts.targetListName ?? FEDEFL_LIST,
      status:
        opts.status ??
        (verifier !== undefined || ((opts.origin ?? 'fedefl') === 'fedefl' && condition === '=')
          ? 'accepted'
          : 'proposed'),
      origin,
    });
    return undefined;
  });
  return { rules, skipped };
}

/** Writes rules as a FEDEFL mapping file: exactly the 14 columns, CRLF line ends. */
export function toFedeflCsv(rules: readonly FlowMappingRow[]): string {
  const lines = [FEDEFL_MAPPING_COLUMNS.join(',')];
  for (const r of rules) {
    lines.push(
      [
        r.sourceListName,
        r.sourceFlowName,
        r.sourceFlowUuid,
        r.sourceFlowContext,
        r.sourceUnit,
        r.matchCondition,
        r.conversionFactor,
        r.targetFlowName,
        r.targetFlowUuid,
        r.targetFlowContext,
        r.targetUnit,
        r.mapper,
        r.verifier,
        r.lastUpdated,
      ]
        .map(csvField)
        .join(','),
    );
  }
  return `${lines.join('\r\n')}\r\n`;
}
