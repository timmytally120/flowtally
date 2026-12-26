/**
 * The texts a project page holds: Goal and scope and
 * Interpretation each have a fixed list of fields. Plain text only; nothing here reaches
 * the engine. Storage keeps one JSON object per project and page, keyed by the field ids, so a new
 * field needs no migration.
 */

/** `line`: one line; `text`: several lines; `date`: `YYYY-MM-DD`; `choice`: one of `choices`. */
export type ProjectFieldInput = 'line' | 'text' | 'date' | 'choice';

export interface ProjectField<Group extends string = string> {
  readonly id: string;
  readonly label: string;
  readonly group: Group;
  readonly input: ProjectFieldInput;
  /** `iso`: asked for by ISO 14044; `study`: a general fact about the study. */
  readonly origin: 'study' | 'iso';
  /** For `choice`: stored value and label. The empty value means "not stated". */
  readonly choices?: readonly { readonly value: string; readonly label: string }[];
}

export const PROJECT_FIELD_MAX_LINE = 1000;
export const PROJECT_FIELD_MAX_TEXT = 20000;

/** A page's texts by field id: only fields with text are present. */
export type ProjectTexts<Id extends string = string> = Partial<Record<Id, string>>;

export interface ProjectFieldProblem {
  readonly field: string;
  readonly message: string;
}

export function maxLengthOf(field: ProjectField): number {
  return field.input === 'text' ? PROJECT_FIELD_MAX_TEXT : PROJECT_FIELD_MAX_LINE;
}

/** True for a real calendar date written `YYYY-MM-DD`. */
export function isIsoDate(v: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(Date.UTC(y, mo - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === mo - 1 && date.getUTCDate() === d;
}

/**
 * What is wrong with one field's value (`undefined` when it is fine). Blank is always fine, and so
 * is the value already `saved`: a choice field that was free text before keeps its text until the
 * user picks a choice (an older database's LCA type).
 */
export function projectFieldProblem(
  field: ProjectField,
  value: string,
  saved?: string,
): string | undefined {
  if (value.trim() === '' || value === saved) return undefined;
  const max = maxLengthOf(field);
  if (value.length > max) return `At most ${max.toLocaleString('en-US')} characters`;
  if (field.input === 'line' && /[\r\n]/.test(value)) return 'One line only';
  if (field.input === 'date' && !isIsoDate(value)) return 'Enter a date as YYYY-MM-DD';
  if (field.input === 'choice' && !field.choices?.some((c) => c.value === value)) {
    return 'Not one of the choices';
  }
  return undefined;
}

/**
 * A stored choice value as one of the field's choices when it names one by value or label,
 * ignoring case and outer spaces (free text typed before the field became a choice, e.g. LCA type
 * "Full study for internal use" or "unspecified"); other text is kept as it is.
 */
function readChoice(field: ProjectField, value: string): string {
  const key = value.trim().toLowerCase();
  const c = field.choices?.find(
    (x) => x.value.toLowerCase() === key || x.label.toLowerCase() === key,
  );
  return c ? c.value : value;
}

/** One project page's fields, with the checks its texts need. */
export interface ProjectPage<Id extends string> {
  /** The page in a message: `Edit goal and scope of …`. */
  readonly name: string;
  readonly article: 'a' | 'an';
  readonly fields: readonly (ProjectField & { readonly id: Id })[];
  field(id: string): ProjectField | undefined;
  /** Every problem, in field order; `saved` as in `projectFieldProblem`. */
  problems(texts: ProjectTexts<Id>, saved?: ProjectTexts<Id>): ProjectFieldProblem[];
  /** Drops blank fields; blank and absent mean the same. */
  compact(texts: ProjectTexts<Id>): ProjectTexts<Id>;
  /**
   * Checks untrusted input (IPC) and returns it compacted. Throws on anything that isn't an object
   * of known field ids with text values, or on the first field problem. `saved` are the stored
   * texts (see `projectFieldProblem`).
   */
  check(v: unknown, saved?: ProjectTexts<Id>): ProjectTexts<Id>;
  /**
   * Reads a stored value leniently: unknown keys and non-text values are dropped, so data written
   * by a later version still opens. Choice values are read with `readChoice`.
   */
  read(v: unknown): ProjectTexts<Id>;
}

export function projectPage<Id extends string>(
  name: string,
  fields: readonly (ProjectField & { readonly id: Id })[],
): ProjectPage<Id> {
  const byId: ReadonlyMap<string, ProjectField & { readonly id: Id }> = new Map(
    fields.map((f) => [f.id, f]),
  );
  const isRecord = (v: unknown): v is Record<string, unknown> =>
    typeof v === 'object' && v !== null && !Array.isArray(v);

  const problems = (
    texts: ProjectTexts<Id>,
    saved: ProjectTexts<Id> = {},
  ): ProjectFieldProblem[] => {
    const out: ProjectFieldProblem[] = [];
    for (const f of fields) {
      const v = texts[f.id];
      if (v === undefined) continue;
      const message = projectFieldProblem(f, v, saved[f.id]);
      if (message) out.push({ field: f.id, message });
    }
    return out;
  };

  const compact = (texts: ProjectTexts<Id>): ProjectTexts<Id> => {
    const out: ProjectTexts<Id> = {};
    for (const f of fields) {
      const v = texts[f.id];
      if (v !== undefined && v.trim() !== '') out[f.id] = v;
    }
    return out;
  };

  return {
    name,
    article: /^[aeiou]/.test(name) ? 'an' : 'a',
    fields,
    field: (id) => byId.get(id),
    problems,
    compact,
    check(v, saved = {}) {
      if (!isRecord(v)) throw new Error(`Invalid ${name}: expected an object`);
      const texts: ProjectTexts<Id> = {};
      for (const [key, value] of Object.entries(v)) {
        const field = byId.get(key);
        if (!field) throw new Error(`Unknown ${name} field "${key}"`);
        if (typeof value !== 'string') throw new Error(`Invalid ${field.label}: expected text`);
        texts[field.id] = value;
      }
      const problem = problems(texts, saved)[0];
      if (problem) {
        throw new Error(`${byId.get(problem.field)?.label ?? problem.field}: ${problem.message}`);
      }
      return compact(texts);
    },
    read(v) {
      if (!isRecord(v)) return {};
      const texts: ProjectTexts<Id> = {};
      for (const [key, value] of Object.entries(v)) {
        const field = byId.get(key);
        if (field && typeof value === 'string') {
          texts[field.id] = field.input === 'choice' ? readChoice(field, value) : value;
        }
      }
      return compact(texts);
    },
  };
}
