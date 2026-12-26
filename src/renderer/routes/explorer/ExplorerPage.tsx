import { useCallback, useEffect, useMemo, useState } from 'react';
import { Outlet, useLocation, useNavigate } from 'react-router';
import { LINKS, TEST_IDS } from '../../../shared/testids';
import { LoadError, Loading } from '../../components/EmptyState';
import type { SelectMode } from '../../components/tree/tree-logic';
import { TreeView } from '../../components/tree/TreeView';
import { useChangeVersion, useInvoke } from '../../lib/hooks';
import { ExplorerActions } from './ExplorerActions';
import {
  createLoader,
  databaseParametersNode,
  libraryNodes,
  selectedNodeId,
  TreeData,
  type ExpNode,
} from './explorer-nodes';
import { SearchResults } from './SearchResults';
import {
  applySelect,
  effectiveKeys,
  EMPTY_SELECTION,
  isItemKey,
  selectOnly,
  type Selection,
} from './selection';
import './explorer.css';

const SEARCH_DELAY_MS = 200;

export function ExplorerPage() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const libs = useInvoke('library:list', [], [], { refreshOn: ['process', 'stage', 'parameters'] });
  const [filter, setFilter] = useState('all');
  const [text, setText] = useState('');
  const [query, setQuery] = useState('');

  useEffect(() => {
    const t = setTimeout(() => setQuery(text.trim()), SEARCH_DELAY_MS);
    return () => clearTimeout(t);
  }, [text]);

  const version = useChangeVersion(['process', 'stage', 'parameters']);
  const [treeData] = useState(() => new TreeData());
  const loader = useMemo(() => createLoader(treeData, version), [treeData, version]);

  const filterId = filter === 'all' ? undefined : Number(filter);
  const libraries = useMemo(() => libs.data ?? [], [libs.data]);
  const roots = useMemo(
    () =>
      filterId === undefined
        ? [...libraryNodes(libraries), databaseParametersNode]
        : libraryNodes(libraries.filter((l) => l.id === filterId)),
    [libraries, filterId],
  );
  const selected = selectedNodeId(pathname);

  // The multi-selection for Compare; it carries across searches and filters.
  const [selection, setSelection] = useState<Selection>(EMPTY_SELECTION);
  // Another item opened without a click in the list (a copy, a Used by link): it is the selected
  // one.
  const [seenOpen, setSeenOpen] = useState(selected);
  if (seenOpen !== selected) {
    setSeenOpen(selected);
    if (selection.keys.length === 1 && selection.keys[0] !== selected) {
      setSelection(EMPTY_SELECTION);
    }
  }
  const selectedKeys = useMemo(() => effectiveKeys(selection, selected), [selection, selected]);
  const selectedSet = useMemo(() => new Set(selectedKeys), [selectedKeys]);
  const onSelect = useCallback(
    (key: string, mode: SelectMode, visible: readonly string[]) =>
      setSelection((s) => applySelect(s, mode, key, visible, selected)),
    [selected],
  );
  const onOpen = useCallback((key: string) => setSelection(selectOnly(key)), []);

  const onActivate = (node: ExpNode) => {
    const d = node.data;
    if (isItemKey(node.id)) onOpen(node.id);
    if (d.t === 'process') void navigate(LINKS.process(d.id));
    else if (d.t === 'stage') void navigate(LINKS.stage(d.id));
    else if (d.t === 'params') void navigate(LINKS.parameters(d.libId));
    else if (d.t === 'databaseParams') void navigate(LINKS.databaseParameters());
    else if (d.t === 'goalScope') void navigate(LINKS.goalScope(d.libId));
    else if (d.t === 'projectLibs') void navigate(LINKS.projectLibraries(d.libId));
    else if (d.t === 'interpretation') void navigate(LINKS.interpretation(d.libId));
  };

  return (
    <div className="split">
      <aside className="split-side exp-side" aria-label="Explorer">
        <div className="exp-filters">
          <select
            className="select"
            data-testid={TEST_IDS.libraryFilter}
            aria-label="Library"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          >
            <option value="all">All libraries</option>
            {libraries.map((l) => (
              <option key={l.id} value={String(l.id)}>
                {l.name} ({l.kind})
              </option>
            ))}
          </select>
          <input
            type="search"
            className="input"
            data-testid={TEST_IDS.explorerSearch}
            aria-label="Search processes"
            placeholder="Search processes, products and stages"
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </div>
        <ExplorerActions
          libraries={libraries}
          filterLibraryId={filterId}
          selection={selectedKeys}
          picked={selection.keys.length > 0}
          onClearSelection={() => setSelection(EMPTY_SELECTION)}
        />
        <div className="exp-body">
          {libs.data?.length === 0 && !query && <p className="muted exp-note">No libraries.</p>}
          {libs.error ? (
            <LoadError message={libs.error} onRetry={libs.reload} />
          ) : !libs.data ? (
            <Loading />
          ) : query ? (
            <SearchResults
              text={query}
              libraryId={filterId}
              selected={selectedSet}
              onSelect={onSelect}
              onOpen={onOpen}
            />
          ) : (
            <TreeView<ExpNode>
              key={filter}
              roots={roots}
              loadChildren={loader}
              onActivate={onActivate}
              selectedId={selected}
              version={version}
              ariaLabel="Libraries"
              testId={TEST_IDS.explorerTree}
              itemTestId={TEST_IDS.treeItem}
              defaultExpanded={filterId === undefined ? [] : roots.map((r) => r.id)}
              multiSelect={{
                selected: selectedSet,
                isSelectable: (n) => isItemKey(n.id),
                onSelect,
              }}
              renderLabel={(n) => (
                <>
                  <span className="exp-node-name">{n.label}</span>
                  {n.badge && <span className="badge">{n.badge}</span>}
                  {n.sub && <span className="muted exp-node-sub">{n.sub}</span>}
                </>
              )}
            />
          )}
        </div>
      </aside>
      <div className="split-main">
        <Outlet />
      </div>
    </div>
  );
}
