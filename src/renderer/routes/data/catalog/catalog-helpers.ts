import type {
  CatalogAccess,
  CatalogFormat,
  CatalogItem,
  DownloadFileState,
  DownloadProgress,
} from '../../../../shared/catalog';

export type ItemStatus = CatalogItem['status'];

const STATUS_LABELS: Record<ItemStatus, string> = {
  none: 'Not downloaded',
  pending: 'Waiting',
  downloading: 'Downloading',
  paused: 'Paused',
  complete: 'Downloaded',
  failed: 'Failed',
  cancelled: 'Cancelled',
};

export function statusLabel(status: ItemStatus): string {
  return STATUS_LABELS[status];
}

const FORMAT_LABELS: Record<CatalogFormat, string> = {
  'olca-jsonld': 'openLCA JSON-LD',
  ilcd: 'ILCD',
  ecospold2: 'EcoSpold 2',
  'fedefl-csv': 'FEDEFL mapping files',
  other: 'Other format',
};

export function formatLabel(format: CatalogFormat): string {
  return FORMAT_LABELS[format];
}

const ACCESS_LABELS: Record<CatalogAccess, string> = {
  direct: 'Direct download',
  login: 'Needs an account at the publisher',
  manual: 'Manual download from the publisher',
  'convert-in-openLCA': 'openLCA database: export it as JSON-LD in openLCA',
};

export function accessLabel(access: CatalogAccess): string {
  return ACCESS_LABELS[access];
}

/** Human-readable byte count (binary steps). */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = bytes / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v.toFixed(v >= 100 ? 0 : 1)} ${units[i]}`;
}

/** Sum of the published sizes, or undefined when no file has one. */
export function totalSize(item: CatalogItem): number | undefined {
  let sum = 0;
  let known = false;
  for (const f of item.entry.files) {
    if (f.size !== undefined) {
      sum += f.size;
      known = true;
    }
  }
  return known ? sum : undefined;
}

export function sizeLabel(item: CatalogItem): string {
  const t = totalSize(item);
  return t === undefined ? 'size unknown' : formatBytes(t);
}

export interface AggregateProgress {
  readonly bytes: number;
  readonly total?: number;
  /** 0 to 100 when the total is known. */
  readonly percent?: number;
}

/** Bytes done over all files; the total is known only when every file has one. */
export function aggregateProgress(item: CatalogItem): AggregateProgress {
  const published = new Map(item.entry.files.map((f) => [f.name, f.size]));
  const states = new Map(item.files.map((f) => [f.file, f]));
  let bytes = 0;
  let total = 0;
  let totalKnown = item.entry.files.length > 0;
  const names = new Set([...published.keys(), ...states.keys()]);
  for (const name of names) {
    const st = states.get(name);
    bytes += st?.bytes ?? 0;
    const t = st?.totalBytes ?? published.get(name);
    if (t === undefined) totalKnown = false;
    else total += Math.max(t, st?.bytes ?? 0);
  }
  if (!totalKnown) return { bytes };
  const percent = total > 0 ? Math.min(100, Math.round((bytes / total) * 100)) : 0;
  return { bytes, total, percent };
}

export function progressText(p: AggregateProgress): string {
  return p.total === undefined
    ? formatBytes(p.bytes)
    : `${formatBytes(p.bytes)} of ${formatBytes(p.total)}`;
}

export type CatalogAction =
  | 'download'
  | 'retry'
  | 'resume'
  | 'cancel'
  | 'import'
  | 'loadRules'
  | 'noImporter'
  | 'reveal'
  | 'openPage'
  | 'importFile';

/** Complete files that have a path on disk. */
export function completeFiles(item: CatalogItem): DownloadFileState[] {
  return item.files.filter((f) => f.status === 'complete' && f.path !== undefined);
}

export function firstCompleteFile(item: CatalogItem): DownloadFileState | undefined {
  return completeFiles(item)[0];
}

/** Which actions a card offers, in display order. */
export function actionsFor(item: CatalogItem): CatalogAction[] {
  if (item.entry.access !== 'direct') return ['openPage', 'importFile'];
  switch (item.status) {
    case 'downloading':
      return ['cancel'];
    case 'failed':
      return ['retry'];
    case 'paused':
    case 'cancelled':
      return ['resume'];
    case 'complete': {
      const out: CatalogAction[] = [];
      const f = item.entry.format;
      if (f === 'olca-jsonld' || f === 'ilcd' || f === 'ecospold2') {
        if (firstCompleteFile(item)) out.push('import');
      } else if (f === 'fedefl-csv') out.push('loadRules');
      else out.push('noImporter');
      out.push('reveal');
      return out;
    }
    default:
      return ['download'];
  }
}

/** Retry/Resume may skip the licence dialog once the terms were accepted. */
export function needsLicenceDialog(item: CatalogItem): boolean {
  return item.licenceAcceptedAt === undefined;
}

/** Applies one progress event to the matching item and file (added when new). */
export function applyProgress(items: readonly CatalogItem[], ev: DownloadProgress): CatalogItem[] {
  return items.map((item) => {
    if (item.entry.id !== ev.id) return item;
    const old = item.files.find((f) => f.file === ev.file);
    const next: DownloadFileState = {
      file: ev.file,
      status: ev.status,
      bytes: ev.bytes,
      ...((ev.total ?? old?.totalBytes) !== undefined && {
        totalBytes: ev.total ?? old?.totalBytes,
      }),
      ...(old?.path !== undefined && { path: old.path }),
      ...(ev.error !== undefined && { error: ev.error }),
    };
    const files = old
      ? item.files.map((f) => (f.file === ev.file ? next : f))
      : [...item.files, next];
    const status = files.some((f) => f.status === 'downloading') ? 'downloading' : ev.status;
    return { ...item, files, status };
  });
}

/** Events after which the list is re-read from main (paths, hashes, final state). */
export function isTerminal(status: DownloadProgress['status']): boolean {
  return status === 'complete' || status === 'failed' || status === 'cancelled';
}

export function seedSummary(
  files: readonly {
    file: string;
    inserted: number;
    updated: number;
    kept: number;
    skipped: number;
  }[],
): string {
  if (files.length === 0) return 'No mapping files were found';
  return files
    .map(
      (f) =>
        `${f.file}: ${f.inserted} added, ${f.updated} updated, ${f.kept} kept, ${f.skipped} skipped`,
    )
    .join('; ');
}
