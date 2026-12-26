import type { LibraryInfo } from '../../../../shared/dto';
import { plural } from '../../../components/delete-text';

export const KIND_LABELS: Record<LibraryInfo['kind'], string> = {
  project: 'Project',
  library: 'Library',
  aggregated: 'Aggregated',
};

/** The delete confirmation: names the library and what goes with it. */
export function deleteQuestion(l: Pick<LibraryInfo, 'name' | 'counts'>): string {
  const parts = [
    [l.counts.processes, 'process', 'processes'],
    [l.counts.stages, 'product stage', 'product stages'],
    [l.counts.setups, 'setup', 'setups'],
    [l.counts.methods, 'method', 'methods'],
  ]
    .filter(([n]) => (n as number) > 0)
    .map(([n, one, many]) => plural(n as number, one as string, many as string));
  const what =
    parts.length === 0
      ? ''
      : ` with ${parts.slice(0, -1).join(', ')}${parts.length > 1 ? ' and ' : ''}${parts[parts.length - 1]}`;
  return `Delete "${l.name}"${what}? This cannot be undone.`;
}
