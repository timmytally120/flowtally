import type { Dependents } from '../../shared/dto';
import { TEST_IDS } from '../../shared/testids';
import { SetupsList, UsersList } from './DependentsList';
import { countLabel, refusal, setupEffect } from './delete-text';
import './delete-check.css';

/**
 * What **Delete** shows: for something in use, that it can't be deleted and what uses it;
 * otherwise `question`, with the setups and default methods that would miss it.
 */
export function DeleteCheck({
  name,
  question,
  confirmLabel,
  dependents,
  busy,
  onConfirm,
  onClose,
}: {
  name: string;
  question: string;
  confirmLabel: string;
  dependents: Dependents;
  busy: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const { libraries, users, mutual, setups, defaultMethodOf } = dependents;
  const refused = refusal(name, dependents);
  if (refused !== undefined) {
    return (
      <div className="del-check" role="alert" data-testid={TEST_IDS.deleteRefused}>
        <p className="del-refused">{refused}</p>
        <UsersList libraries={libraries} users={users} />
        <p className="muted">Change or delete what uses it first.</p>
        <div className="del-buttons">
          <button type="button" className="btn btn-small" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    );
  }
  return (
    <div className="del-check" role="alert">
      <p className="del-question">{question}</p>
      {mutual.length > 0 && (
        <p>
          These libraries use it, and it uses them, so none of them can go first:{' '}
          {mutual.map((l) => `${l.library} (${countLabel(l)})`).join(', ')}.
        </p>
      )}
      {setups.length > 0 && <SetupsList setups={setups} remark={setupEffect} />}
      {defaultMethodOf.length > 0 && (
        <p>The default method of {defaultMethodOf.join(', ')} is in it.</p>
      )}
      <div className="del-buttons">
        <button
          type="button"
          className="btn btn-small btn-danger"
          disabled={busy}
          data-testid={TEST_IDS.deleteConfirm}
          onClick={onConfirm}
        >
          {confirmLabel}
        </button>
        <button type="button" className="btn btn-small" onClick={onClose}>
          Cancel
        </button>
      </div>
    </div>
  );
}
