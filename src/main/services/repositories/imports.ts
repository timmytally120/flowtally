import type Database from 'better-sqlite3';
import type { ImportSummary } from '../../../core/model';
import type {
  DiagnosticRow,
  DiagnosticsQuery,
  ImportHistoryDetail,
  ImportHistoryItem,
  Page,
} from '../../../shared/dto';
import { bool, stmt } from './util';

/** Records an import run and its kept diagnostics; returns the import id. */
export function saveImport(
  db: Database.Database,
  file: string,
  summary: ImportSummary,
  libraryId?: number,
): number {
  return db.transaction(() => {
    const id = Number(
      stmt(
        db,
        `INSERT INTO imports (file, front_end, kind, project, truncated,
           incomplete_item, last_row, counts_json, diagnostic_counts_json, imported_at, format,
           library_id, details_json, replaced_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        file,
        summary.frontEnd,
        summary.kind,
        summary.project ?? null,
        bool(summary.truncated),
        summary.incompleteItem ?? null,
        summary.lastRow,
        JSON.stringify(summary.counts),
        JSON.stringify(summary.diagnosticCounts),
        new Date().toISOString(),
        summary.format,
        libraryId ?? null,
        summary.details ? JSON.stringify(summary.details) : null,
        summary.replaced ? JSON.stringify(summary.replaced) : null,
      ).lastInsertRowid,
    );
    const ins = stmt(
      db,
      `INSERT INTO import_diagnostics (import_id, idx, severity, code, row, item, message)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    summary.diagnostics.forEach((d, i) =>
      ins.run(id, i, d.severity, d.code, d.row ?? null, d.item ?? null, d.message),
    );
    return id;
  })();
}

interface ImportRow {
  id: number;
  file: string;
  format: string;
  front_end: string;
  kind: string;
  project: string | null;
  truncated: number;
  incomplete_item: string | null;
  last_row: number;
  counts_json: string;
  diagnostic_counts_json: string;
  imported_at: string;
  library_id: number | null;
  library: string | null;
  details_json: string | null;
  replaced_json: string | null;
}

const IMPORT_SELECT = `SELECT i.id, i.file, i.format, i.front_end, i.kind, i.project,
    i.truncated, i.incomplete_item, i.last_row, i.counts_json, i.diagnostic_counts_json,
    i.imported_at, i.library_id, l.name AS library, i.details_json, i.replaced_json
  FROM imports i LEFT JOIN libraries l ON l.id = i.library_id`;

function baseName(file: string): string {
  const parts = file.split(/[\\/]/).filter((p) => p !== '');
  return parts[parts.length - 1] ?? file;
}

function parseRecord(json: string): Record<string, number> {
  try {
    const v = JSON.parse(json) as unknown;
    return v && typeof v === 'object' ? (v as Record<string, number>) : {};
  } catch {
    return {};
  }
}

type Severity = DiagnosticRow['severity'];

function toItem(r: ImportRow, severities: Map<string, Severity>): ImportHistoryItem {
  const diagnosticCounts = parseRecord(r.diagnostic_counts_json);
  let errors = 0;
  let warnings = 0;
  for (const [code, n] of Object.entries(diagnosticCounts)) {
    const sev = severities.get(code);
    if (sev === 'error') errors += n;
    else if (sev === 'warning') warnings += n;
  }
  return {
    id: r.id,
    file: r.file,
    fileName: baseName(r.file),
    format: r.format as ImportHistoryItem['format'],
    frontEnd: r.front_end,
    kind: r.kind,
    project: r.project ?? undefined,
    libraryId: r.library_id ?? undefined,
    library: r.library ?? undefined,
    importedAt: r.imported_at,
    counts: parseRecord(r.counts_json),
    replaced: r.replaced_json ? parseRecord(r.replaced_json) : {},
    diagnosticCounts,
    errors,
    warnings,
    truncated: r.truncated !== 0,
    incompleteItem: r.incomplete_item ?? undefined,
  };
}

/** Severity per code for one import (from its kept diagnostics; the worst severity wins). */
function severitiesOf(db: Database.Database, importId: number): Map<string, Severity> {
  const rank = { info: 0, warning: 1, error: 2 } as const;
  const m = new Map<string, Severity>();
  const rows = stmt(
    db,
    'SELECT DISTINCT code, severity FROM import_diagnostics WHERE import_id = ?',
  ).all(importId) as { code: string; severity: Severity }[];
  for (const r of rows) {
    const cur = m.get(r.code);
    if (!cur || rank[r.severity] > rank[cur]) m.set(r.code, r.severity);
  }
  return m;
}

/** Past imports, newest first, with the library's current name. */
export function listImports(db: Database.Database): ImportHistoryItem[] {
  const rows = stmt(
    db,
    `${IMPORT_SELECT} ORDER BY i.imported_at DESC, i.id DESC`,
  ).all() as ImportRow[];
  return rows.map((r) => toItem(r, severitiesOf(db, r.id)));
}

/** One import with its summary fields; throws when the id is unknown. */
export function getImport(db: Database.Database, id: number): ImportHistoryDetail {
  const r = stmt(db, `${IMPORT_SELECT} WHERE i.id = ?`).get(id) as ImportRow | undefined;
  if (!r) throw new Error(`Import ${id} does not exist`);
  const kept = stmt(db, 'SELECT COUNT(*) AS n FROM import_diagnostics WHERE import_id = ?').get(
    id,
  ) as { n: number };
  let details: Record<string, string> | undefined;
  if (r.details_json) {
    try {
      details = JSON.parse(r.details_json) as Record<string, string>;
    } catch {
      details = undefined;
    }
  }
  return {
    ...toItem(r, severitiesOf(db, id)),
    lastRow: r.last_row,
    details,
    keptDiagnostics: kept.n,
  };
}

/** A page of an import's kept diagnostics, filtered. */
export function listImportDiagnostics(
  db: Database.Database,
  query: DiagnosticsQuery,
): Page<DiagnosticRow> {
  const where = ['import_id = ?'];
  const args: (string | number)[] = [query.importId];
  if (query.severity) {
    where.push('severity = ?');
    args.push(query.severity);
  }
  if (query.code) {
    where.push('code = ?');
    args.push(query.code);
  }
  const text = query.text?.trim();
  if (text) {
    const like = `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    where.push(`(message LIKE ? ESCAPE '\\' OR item LIKE ? ESCAPE '\\')`);
    args.push(like, like);
  }
  const limit = Math.min(1000, Math.max(1, Math.floor(query.limit ?? 200)));
  const offset = Math.max(0, Math.floor(query.offset ?? 0));
  const w = where.join(' AND ');
  const total = (
    stmt(db, `SELECT COUNT(*) AS n FROM import_diagnostics WHERE ${w}`).get(...args) as {
      n: number;
    }
  ).n;
  const rows = stmt(
    db,
    `SELECT severity, code, row, item, message FROM import_diagnostics WHERE ${w}
     ORDER BY idx LIMIT ? OFFSET ?`,
  ).all(...args, limit, offset) as {
    severity: Severity;
    code: string;
    row: number | null;
    item: string | null;
    message: string;
  }[];
  return {
    items: rows.map((r) => ({
      severity: r.severity,
      code: r.code,
      message: r.message,
      ...(r.item !== null ? { item: r.item } : {}),
      ...(r.row !== null ? { row: r.row } : {}),
    })),
    total,
    offset,
  };
}
