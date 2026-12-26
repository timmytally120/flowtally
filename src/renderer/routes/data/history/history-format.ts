import type { ImportFormat } from '../../../../core/model';
import { countPhrase } from '../import/import-helpers';

const FORMAT_LABELS: Record<ImportFormat, string> = {
  'olca-jsonld': 'openLCA JSON-LD',
  ilcd: 'ILCD',
  ecospold2: 'EcoSpold 2',
  ecospold1: 'EcoSpold 1',
  'process-template': 'Process template',
  'cf-template': 'CF template',
};

export function formatLabel(format: string): string {
  return FORMAT_LABELS[format as ImportFormat] ?? format;
}

/**
 * "12 processes, 3 methods · 2 replaced": non-zero counts, largest first, at most `max` shown,
 * then how many records replaced ones already in the library.
 */
export function countsSummary(
  counts: Readonly<Record<string, number>>,
  max = 3,
  replaced: Readonly<Record<string, number>> = {},
): string {
  const parts = Object.entries(counts)
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  if (parts.length === 0) return 'Nothing stored';
  const shown = parts.slice(0, max).map(([k, n]) => countPhrase(k, n));
  const text = parts.length > max ? `${shown.join(', ')}, …` : shown.join(', ');
  const n = Object.values(replaced).reduce((a, b) => a + (b > 0 ? b : 0), 0);
  return n > 0 ? `${text} · ${n.toLocaleString('en-US')} replaced` : text;
}

export function formatDateTime(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}
