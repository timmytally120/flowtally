import type { Dropped } from './draft-stash';

const LABEL: Record<string, string> = {
  process: 'process',
  stage: 'product stage',
  setup: 'calculation setup',
  parameters: 'the library parameters',
  'database-parameters': 'the database parameters',
  'goal-scope': 'the Goal and scope',
  interpretation: 'the Interpretation',
  'project-libraries': 'the project’s libraries',
};

/** One dropped draft in words: `process "Steel sheet"`, `a new product stage`. */
export function describeDropped({ key, value }: Dropped): string {
  const [kind = '', second] = key.split(':');
  const label = LABEL[kind] ?? kind;
  if (label.startsWith('the ')) return label;
  const raw = (value as { name?: unknown } | null)?.name;
  const name = typeof raw === 'string' ? raw.trim() : '';
  if (second === 'new') return name ? `new ${label} "${name}"` : `a new ${label}`;
  return name ? `${label} "${name}"` : label;
}

/** The notice shown when unsaved drafts were dropped because their objects no longer exist. */
export function droppedDraftsMessage(dropped: readonly Dropped[]): string {
  const what = dropped.map(describeDropped);
  return what.length === 1
    ? `Dropped your unsaved edits to ${what[0]}: it no longer exists.`
    : `Dropped your unsaved edits to ${what.length} objects that no longer exist: ${what.join(', ')}.`;
}
