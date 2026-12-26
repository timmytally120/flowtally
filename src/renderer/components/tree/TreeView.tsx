import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { errorMessage } from '../../lib/ipc';
import {
  clickMode,
  flattenTree,
  keyMode,
  stripMoreKey,
  treeKeyAction,
  type ChildState,
  type FlatRow,
  type KeyResult,
  type SelectMode,
  type TreeNodeBase,
} from './tree-logic';
import './tree.css';

export interface TreeViewProps<N extends TreeNodeBase> {
  roots: readonly N[];
  /** Children of `node`, one page at a time; `cursor` is 0 for the first page, then the `next` of the previous one. */
  loadChildren: (node: N, cursor: number) => Promise<{ nodes: N[]; next?: number }>;
  /** Called for leaves; folders toggle instead. */
  onActivate: (node: N) => void;
  selectedId?: string | undefined;
  renderLabel?: (node: N) => ReactNode;
  /** When this changes, open folders reload their children. */
  version?: number;
  ariaLabel: string;
  testId?: string;
  itemTestId?: string;
  defaultExpanded?: readonly string[];
  /**
   * Multi-selection: the selected ids (shown as selected instead of `selectedId`,
   * which is then marked as the open row), which nodes can be selected, and what Ctrl/⌘+click,
   * Shift+click, Ctrl/⌘+Space and Ctrl/⌘+A do. `visible` lists the selectable rows on screen.
   */
  multiSelect?: {
    selected: ReadonlySet<string>;
    isSelectable: (node: N) => boolean;
    onSelect: (key: string, mode: SelectMode, visible: readonly string[]) => void;
  };
}

const INDENT_PX = 14;

/** A keyboard-accessible tree with lazily loaded, paged children (WAI-ARIA tree pattern, flat rows). */
export function TreeView<N extends TreeNodeBase>({
  roots,
  loadChildren,
  onActivate,
  selectedId,
  renderLabel,
  version = 0,
  ariaLabel,
  testId,
  itemTestId,
  defaultExpanded,
  multiSelect,
}: TreeViewProps<N>) {
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(defaultExpanded));
  const [children, setChildren] = useState<Map<string, ChildState<N>>>(() => new Map());
  const [focusKey, setFocusKey] = useState<string>();
  const inflight = useRef(new Set<string>());
  const generation = useRef(0);
  const loaderRef = useRef(loadChildren);
  const itemRefs = useRef(new Map<string, HTMLElement>());

  const rows = useMemo(() => flattenTree(roots, expanded, children), [roots, expanded, children]);
  const nodesRef = useRef(new Map<string, N>());
  // Refreshed in an effect that runs before the loading effects below.
  useEffect(() => {
    loaderRef.current = loadChildren;
    nodesRef.current = new Map(rows.flatMap((r) => (r.node ? [[r.key, r.node] as const] : [])));
  });

  const fetchChildren = useCallback(
    (node: N, cursor: number, mode: 'first' | 'more' | 'refresh') => {
      const flight = `${node.id}@${cursor}`;
      if (inflight.current.has(flight)) return;
      inflight.current.add(flight);
      const gen = generation.current;
      if (mode === 'first') setChildren((m) => new Map(m).set(node.id, { status: 'loading' }));
      loaderRef
        .current(node, cursor)
        .then(
          (res) => {
            if (gen !== generation.current) return;
            setChildren((m) => {
              const prev = m.get(node.id);
              const base = mode === 'more' && prev?.status === 'ready' ? prev.nodes : [];
              return new Map(m).set(node.id, {
                status: 'ready',
                nodes: [...base, ...res.nodes],
                ...(res.next !== undefined && { next: res.next }),
              });
            });
          },
          (e: unknown) => {
            if (gen !== generation.current) return;
            setChildren((m) =>
              new Map(m).set(node.id, { status: 'error', message: errorMessage(e) }),
            );
          },
        )
        .finally(() => inflight.current.delete(flight));
    },
    [],
  );

  // Load children of every open folder that has none yet.
  useEffect(() => {
    for (const id of expanded) {
      const node = nodesRef.current.get(id);
      if (node?.hasChildren && !children.has(id)) fetchChildren(node, 0, 'first');
    }
  }, [rows, expanded, children, fetchChildren]);

  // Data changed underneath: reload open folders in place, forget closed ones.
  const firstVersion = useRef(true);
  useEffect(() => {
    if (firstVersion.current) {
      firstVersion.current = false;
      return;
    }
    generation.current++;
    inflight.current.clear();
    setChildren((m) => new Map([...m].filter(([id]) => expanded.has(id))));
    for (const id of expanded) {
      const node = nodesRef.current.get(id);
      if (node?.hasChildren) fetchChildren(node, 0, 'refresh');
    }
    // Only a version change reloads.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version]);

  const canSelect = (row: FlatRow<N>) =>
    multiSelect !== undefined &&
    row.kind === 'node' &&
    row.node !== undefined &&
    multiSelect.isSelectable(row.node);
  const selectable = rows.filter(canSelect).map((r) => r.key);

  const focusables = rows.filter((r) => r.kind === 'node' || r.kind === 'more');
  const tabStop =
    (focusKey !== undefined && focusables.some((r) => r.key === focusKey) && focusKey) ||
    (selectedId !== undefined && focusables.some((r) => r.key === selectedId) && selectedId) ||
    focusables[0]?.key;

  const toggle = (key: string, open: boolean) => {
    setExpanded((s) => {
      const next = new Set(s);
      if (open) next.add(key);
      else next.delete(key);
      return next;
    });
    if (!open) {
      setChildren((m) => {
        const next = new Map(m);
        next.delete(key);
        return next;
      });
    }
  };

  const activate = (row: FlatRow<N>) => {
    setFocusKey(row.key);
    if (row.kind === 'more') {
      const parentId = stripMoreKey(row.key);
      const parent = nodesRef.current.get(parentId);
      const state = children.get(parentId);
      if (parent && state?.status === 'ready' && state.next !== undefined) {
        fetchChildren(parent, state.next, 'more');
      }
    } else if (row.node) {
      if (row.expandable) toggle(row.key, !row.expanded);
      else onActivate(row.node);
    }
  };

  const apply = (row: FlatRow<N>, r: KeyResult) => {
    switch (r.type) {
      case 'focus':
        setFocusKey(r.key);
        itemRefs.current.get(r.key)?.focus();
        break;
      case 'expand':
        toggle(r.key, true);
        break;
      case 'collapse':
        toggle(r.key, false);
        break;
      case 'activate':
        activate(row);
        break;
    }
  };

  return (
    <div
      role="tree"
      aria-label={ariaLabel}
      {...(multiSelect && { 'aria-multiselectable': true })}
      className="tree"
      data-testid={testId}
    >
      {rows.map((row) => {
        const pad = { paddingLeft: 6 + (row.level - 1) * INDENT_PX };
        if (row.kind === 'loading' || row.kind === 'error' || row.kind === 'empty') {
          return (
            <div
              key={row.key}
              role="treeitem"
              aria-disabled="true"
              aria-level={row.level}
              className={`tree-row tree-note${row.kind === 'error' ? ' tree-note-error' : ''}`}
              style={pad}
            >
              <span className="tree-twisty" aria-hidden="true" />
              {row.label}
            </div>
          );
        }
        const isOpen = row.node !== undefined && row.node.id === selectedId;
        const selected = multiSelect ? multiSelect.selected.has(row.key) : isOpen;
        return (
          <div
            key={row.key}
            role="treeitem"
            ref={(el) => {
              if (el) itemRefs.current.set(row.key, el);
              else itemRefs.current.delete(row.key);
            }}
            aria-level={row.level}
            aria-selected={selected}
            {...(row.kind === 'node' && row.expandable && { 'aria-expanded': row.expanded })}
            tabIndex={row.key === tabStop ? 0 : -1}
            className={`tree-row${selected ? ' tree-row-selected' : ''}${multiSelect && isOpen ? ' tree-row-open' : ''}${row.kind === 'more' ? ' tree-more' : ''}`}
            style={pad}
            data-testid={row.kind === 'more' ? 'tree-more' : itemTestId}
            onClick={(e) => {
              const mode = canSelect(row) ? clickMode(e) : undefined;
              if (multiSelect && mode) {
                setFocusKey(row.key);
                multiSelect.onSelect(row.key, mode, selectable);
              } else activate(row);
            }}
            onFocus={() => setFocusKey(row.key)}
            onKeyDown={(e) => {
              const mode = multiSelect ? keyMode(e) : undefined;
              if (multiSelect && mode && (mode === 'all' || canSelect(row))) {
                e.preventDefault();
                multiSelect.onSelect(row.key, mode, selectable);
                return;
              }
              if (e.ctrlKey || e.metaKey || e.altKey) return;
              const r = treeKeyAction(rows, row.key, e.key);
              if (r.type === 'none') return;
              e.preventDefault();
              apply(row, r);
            }}
          >
            <span className="tree-twisty" aria-hidden="true">
              {row.expandable ? (row.expanded ? '▾' : '▸') : ''}
            </span>
            <span className="tree-label">
              {row.node && renderLabel ? renderLabel(row.node) : row.label}
            </span>
          </div>
        );
      })}
    </div>
  );
}
