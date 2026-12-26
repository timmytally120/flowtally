/**
 * Copying a method into a project, deleting a project method, and the form that adds or edits one
 * characterisation factor. A library method is copied to a project first and the copy is edited;
 * every save is one step of the top bar's Undo.
 */
import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import {
  COMPARTMENT_SPELLINGS,
  COMPARTMENTS,
  type Compartment,
  UNSPECIFIED,
} from '../../../core/model/compartments';
import type { MethodFactorInput, MethodFactorRow, MethodInfo } from '../../../shared/dto';
import { LINKS } from '../../../shared/testids';
import { useToasts } from '../../components/Toasts';
import { useInvoke } from '../../lib/hooks';
import { errorMessage, invoke } from '../../lib/ipc';
import { buildUnitIndex, EMPTY_UNITS, Typeahead, UnitSelect } from '../process/fields';
import { SUBCOMPARTMENT_SUGGESTIONS } from '../process/sections';
import { METHOD_TEST_IDS } from './testids';

/** "UX Seed method (copy)", then "(copy 2)", … until no method has the name. */
export function copyName(name: string, taken: ReadonlySet<string>): string {
  const first = `${name} (copy)`;
  if (!taken.has(first)) return first;
  for (let n = 2; ; n++) {
    const next = `${name} (copy ${n})`;
    if (!taken.has(next)) return next;
  }
}

/** **Copy to project…**: a project and a name no method has, then the copy opens. */
export function CopyMethod({ method }: { method: MethodInfo }) {
  const navigate = useNavigate();
  const toasts = useToasts();
  const libraries = useInvoke('library:list', [], [], { refreshOn: 'all' });
  const methods = useInvoke('method:list', [], [], { refreshOn: ['method'] });
  const projects = (libraries.data ?? []).filter((l) => l.editable);
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState<number>();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const taken = useMemo(() => new Set((methods.data ?? []).map((m) => m.name)), [methods.data]);
  const projectId = projects.find((l) => l.id === target)?.id ?? projects[0]?.id;
  const trimmed = name.trim();
  const clash = taken.has(trimmed);

  const start = () => {
    setName(copyName(method.name, taken));
    setOpen(true);
  };
  const submit = async () => {
    if (projectId === undefined || trimmed === '' || clash) return;
    setBusy(true);
    try {
      const copied = await invoke('method:copy', {
        id: method.id,
        toLibraryId: projectId,
        name: trimmed,
      });
      setOpen(false);
      toasts.info(`Copied to "${copied.library}" as "${copied.name}"`);
      void navigate(LINKS.method(copied.id));
    } catch (e) {
      toasts.error(e, 'Copy method');
    } finally {
      setBusy(false);
    }
  };

  if (!open) {
    return (
      <button
        type="button"
        className="btn btn-small"
        data-testid={METHOD_TEST_IDS.copyMethod}
        disabled={projects.length === 0}
        title={
          projects.length === 0
            ? 'Create a project first'
            : 'Copy this method into a project, where it can be edited'
        }
        onClick={start}
      >
        Copy to project…
      </button>
    );
  }
  return (
    <form
      className="mth-copy"
      data-testid={METHOD_TEST_IDS.copyForm}
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <label>
        <span className="muted">Project</span>
        <select
          className="select"
          value={projectId ?? ''}
          aria-label="Target project"
          onChange={(e) => setTarget(Number(e.target.value))}
        >
          {projects.map((l) => (
            <option key={l.id} value={l.id}>
              {l.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        <span className="muted">Name</span>
        <input
          className="input"
          type="text"
          aria-label="Name of the copy"
          aria-invalid={clash || trimmed === '' || undefined}
          data-testid={METHOD_TEST_IDS.copyName}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <button
        type="submit"
        className="btn btn-small btn-primary"
        data-testid={METHOD_TEST_IDS.copyConfirm}
        disabled={busy || projectId === undefined || trimmed === '' || clash}
      >
        Copy
      </button>
      <button type="button" className="btn btn-small" onClick={() => setOpen(false)}>
        Cancel
      </button>
      {clash && (
        <span className="field-error" role="alert">
          A method with this name exists. Setups that name a method without its library would no
          longer know which one is meant.
        </span>
      )}
    </form>
  );
}

/** **Delete method** for a project method, with a confirmation; Undo brings it back. */
export function DeleteMethod({ method }: { method: MethodInfo }) {
  const navigate = useNavigate();
  const toasts = useToasts();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const remove = async () => {
    setBusy(true);
    try {
      await invoke('method:delete', { id: method.id });
      toasts.info(`Deleted method "${method.name}"`);
      void navigate('/methods');
    } catch (e) {
      toasts.error(e, 'Delete method');
    } finally {
      setBusy(false);
    }
  };
  if (!confirming) {
    return (
      <button
        type="button"
        className="btn btn-small btn-danger"
        data-testid={METHOD_TEST_IDS.deleteMethod}
        onClick={() => setConfirming(true)}
      >
        Delete method
      </button>
    );
  }
  return (
    <span className="mth-confirm">
      <span>
        Delete "{method.name}"? Setups that name it can't calculate until you choose another method.
      </span>
      <button
        type="button"
        className="btn btn-small btn-danger"
        disabled={busy}
        onClick={() => void remove()}
      >
        Confirm delete
      </button>
      <button type="button" className="btn btn-small" onClick={() => setConfirming(false)}>
        Cancel
      </button>
    </span>
  );
}

const BLANK: MethodFactorInput = {
  substance: '',
  compartment: 'air',
  subCompartment: UNSPECIFIED,
  value: Number.NaN,
  unit: 'kg',
};

/** The form's fields of a row (no id; a blank CAS or location left out). */
function inputOf(
  r: Omit<MethodFactorRow, 'id' | 'cas'> & { cas?: string | undefined },
): MethodFactorInput {
  return {
    substance: r.substance,
    compartment: r.compartment,
    subCompartment: r.subCompartment,
    ...(r.cas !== undefined && r.cas !== '' && { cas: r.cas }),
    ...(r.location !== undefined && { location: r.location }),
    value: r.value,
    unit: r.unit,
  };
}

const parseValue = (text: string): number => {
  const t = text.trim();
  return t === '' ? Number.NaN : Number(t);
};

/**
 * Adds a factor to an impact category, or edits `row`. The substance is suggested from the
 * substance list (a name it doesn't know can still be saved, with a note); main checks the rest.
 */
export function FactorForm({
  methodId,
  impactCategory,
  row,
  onDone,
}: {
  methodId: number;
  impactCategory: string;
  row?: MethodFactorRow;
  onDone: () => void;
}) {
  const toasts = useToasts();
  const unitList = useInvoke('units:list', [], []);
  const units = useMemo(
    () => (unitList.data ? buildUnitIndex(unitList.data) : EMPTY_UNITS),
    [unitList.data],
  );
  const [f, setF] = useState<MethodFactorInput>(() => (row ? inputOf(row) : BLANK));
  const [valueText, setValueText] = useState(row ? String(row.value) : '');
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const known = useKnownSubstance(f.substance, f.compartment);
  const compartment = f.compartment as Compartment;
  const listId = `mth-sub-${methodId}`;
  const change = (patch: Partial<MethodFactorInput>) => setF((x) => ({ ...x, ...patch }));

  const save = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await invoke('method:save-factor', {
        id: methodId,
        impactCategory,
        factor: { ...f, value: parseValue(valueText) },
        ...(row && { factorId: row.id }),
      });
      toasts.info(`${row ? 'Saved' : 'Added'} the factor for "${f.substance.trim()}"`);
      onDone();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="mth-factor-form"
      data-testid={METHOD_TEST_IDS.factorForm}
      aria-label={row ? 'Edit factor' : 'Add factor'}
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <label className="mth-ff-substance">
        <span className="muted">Substance</span>
        <Typeahead
          kind="substances"
          compartment={compartment}
          value={f.substance}
          label="Substance"
          path="factor.substance"
          testId={METHOD_TEST_IDS.factorSubstance}
          onText={(v) => change({ substance: v })}
          onPick={(s) =>
            setF((x) =>
              inputOf({
                ...x,
                substance: s.label,
                ...(s.unit && { unit: s.unit }),
                cas: s.cas,
              }),
            )
          }
        />
      </label>
      <label>
        <span className="muted">Compartment</span>
        <select
          className="select"
          aria-label="Compartment"
          data-testid={METHOD_TEST_IDS.factorCompartment}
          value={f.compartment}
          onChange={(e) => change({ compartment: e.target.value })}
        >
          {COMPARTMENTS.map((c) => (
            <option key={c} value={c}>
              {COMPARTMENT_SPELLINGS[c].short}
            </option>
          ))}
        </select>
      </label>
      <label>
        <span className="muted">Sub-compartment</span>
        <input
          className="input"
          type="text"
          list={listId}
          aria-label="Sub-compartment"
          data-testid={METHOD_TEST_IDS.factorSubCompartment}
          value={f.subCompartment}
          onChange={(e) => change({ subCompartment: e.target.value })}
        />
        <datalist id={listId}>
          {(SUBCOMPARTMENT_SUGGESTIONS[compartment] ?? []).map((s) => (
            <option key={s} value={s} />
          ))}
        </datalist>
      </label>
      <label>
        <span className="muted">Factor</span>
        <input
          className="input num"
          type="text"
          inputMode="decimal"
          aria-label="Factor"
          data-testid={METHOD_TEST_IDS.factorValue}
          value={valueText}
          onChange={(e) => setValueText(e.target.value)}
        />
      </label>
      <label>
        <span className="muted">Unit</span>
        <UnitSelect
          value={f.unit}
          units={units}
          label="Unit"
          path="factor.unit"
          testId={METHOD_TEST_IDS.factorUnit}
          onChange={(v) => change({ unit: v })}
        />
      </label>
      <div className="mth-ff-actions">
        <button
          type="submit"
          className="btn btn-small btn-primary"
          data-testid={METHOD_TEST_IDS.factorSave}
          disabled={busy}
        >
          {row ? 'Save factor' : 'Add factor'}
        </button>
        <button type="button" className="btn btn-small" onClick={onDone}>
          Cancel
        </button>
      </div>
      {known === false && (
        <p className="muted mth-ff-note">
          "{f.substance.trim()}" is not in the substance list for this compartment. The factor
          applies only to flows of exactly this name.
        </p>
      )}
      {error && (
        <p className="field-error mth-ff-note" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}

/** Whether the substance list has this name in this compartment; undefined while unknown. */
function useKnownSubstance(substance: string, compartment: string): boolean | undefined {
  // The answer is kept with the question it answers, so a stale one is never shown.
  const [answer, setAnswer] = useState<{ key: string; known: boolean }>();
  const name = substance.trim().toLowerCase();
  const key = `${compartment}\t${name}`;
  useEffect(() => {
    if (name === '') return;
    let live = true;
    const timer = setTimeout(() => {
      invoke('search:substances', { text: name, compartment, limit: 50 })
        .then((rows) => {
          if (live) setAnswer({ key, known: rows.some((r) => r.name.toLowerCase() === name) });
        })
        .catch(() => undefined);
    }, 300);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [name, compartment, key]);
  return name !== '' && answer?.key === key ? answer.known : undefined;
}
