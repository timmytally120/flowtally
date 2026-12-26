import { Link } from 'react-router';
import { LINKS, TEST_IDS } from '../../../shared/testids';
import { EmptyState, LoadError, Loading } from '../../components/EmptyState';
import { clickMode, keyMode, type SelectMode } from '../../components/tree/tree-logic';
import { useRovingList } from '../../components/tree/useRoving';
import { useInvoke } from '../../lib/hooks';
import { stageTypeLabel } from './categories';
import { ids } from './explorer-nodes';

const LIMIT = 100;

interface Hit {
  kind: 'stage' | 'process';
  id: number;
  node: string;
  to: string;
  name: string;
  badge?: string;
  meta: string;
}

/**
 * Explorer search: product stages (with their type) and processes whose names match. The library
 * filter is applied by the main process before the limit. Results share the Explorer's
 * multi-selection: a plain click opens one (`onOpen`), Ctrl/⌘+click, Shift+click,
 * Ctrl/⌘+Space and Ctrl/⌘+A select without opening.
 */
export function SearchResults({
  text,
  libraryId,
  selected,
  onSelect,
  onOpen,
}: {
  text: string;
  libraryId: number | undefined;
  selected: ReadonlySet<string>;
  onSelect: (key: string, mode: SelectMode, visible: readonly string[]) => void;
  onOpen: (key: string) => void;
}) {
  const result = useInvoke(
    'search:explorer',
    [{ text, limit: LIMIT, ...(libraryId !== undefined && { libraryId }) }],
    [text, libraryId],
    { refreshOn: ['process', 'stage'] },
  );
  const data = result.data;
  const items: Hit[] = data
    ? [
        ...data.stages.map((s) => ({
          kind: 'stage' as const,
          id: s.id,
          node: ids.stage(s.id),
          to: LINKS.stage(s.id),
          name: s.name || '(unnamed stage)',
          badge: stageTypeLabel(s.stageType),
          meta: s.library,
        })),
        ...data.processes.map((p) => ({
          kind: 'process' as const,
          id: p.id,
          node: ids.process(p.id),
          to: LINKS.process(p.id),
          name: p.name,
          meta: `${p.products.join(', ')}${p.products.length > 0 ? ' · ' : ''}${p.library}`,
        })),
      ]
    : [];
  const roving = useRovingList(items.length);

  if (result.error) return <LoadError message={result.error} onRetry={result.reload} />;
  if (result.loading && !data) return <Loading label="Searching…" />;
  if (items.length === 0) {
    return <EmptyState title="No matches">Try fewer letters, or another library.</EmptyState>;
  }
  const visible = items.map((h) => h.node);
  const capped = (shown: number, total: number, what: string) =>
    total > shown && (
      <p className="muted exp-note">
        Showing the first {shown} of {total} {what}. Type more to narrow down.
      </p>
    );
  return (
    <>
      <ul
        className="exp-results"
        role="listbox"
        aria-label="Search results"
        aria-multiselectable="true"
      >
        {items.map((h, i) => {
          const props = roving.itemProps(i);
          const isSelected = selected.has(h.node);
          return (
            <li key={h.node} role="presentation">
              <Link
                to={h.to}
                role="option"
                aria-selected={isSelected}
                className={`exp-result${isSelected ? ' exp-result-selected' : ''}`}
                data-testid={TEST_IDS.searchResult}
                data-kind={h.kind}
                {...props}
                onClick={(e) => {
                  const mode = clickMode(e);
                  if (mode) {
                    // Selects only: without this, a modified click opens the link in a new window.
                    e.preventDefault();
                    onSelect(h.node, mode, visible);
                  } else onOpen(h.node);
                }}
                onKeyDown={(e) => {
                  const mode = keyMode(e);
                  if (mode) {
                    e.preventDefault();
                    onSelect(h.node, mode, visible);
                  } else props.onKeyDown(e);
                }}
              >
                <span className="exp-result-name">
                  {h.name}
                  {h.badge && <span className="badge exp-result-badge">{h.badge}</span>}
                </span>
                <span className="exp-result-meta muted">{h.meta}</span>
              </Link>
            </li>
          );
        })}
      </ul>
      {data && capped(data.stages.length, data.stageTotal, 'product stages')}
      {data && capped(data.processes.length, data.processTotal, 'processes')}
    </>
  );
}
