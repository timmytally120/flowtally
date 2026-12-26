import { TEST_IDS } from '../../shared/testids';

/** Says that a new object's editor reopened with the edits left unsaved last time. */
export function RestoredDraftBanner({ what, onDiscard }: { what: string; onDiscard: () => void }) {
  return (
    <div className="banner" role="status" data-testid={TEST_IDS.restoredDraft}>
      <span>Restored your unsaved new {what}.</span>
      <span className="toolbar-spacer" />
      <button type="button" className="btn" data-testid={TEST_IDS.discardDraft} onClick={onDiscard}>
        Discard
      </button>
    </div>
  );
}

/**
 * Says that the edits left unsaved last time were made before the object changed elsewhere (an
 * Undo, an import) and are shown on top of its new stored value. `what`: "this process".
 */
export function StaleDraftBanner({ what, onDiscard }: { what: string; onDiscard: () => void }) {
  return (
    <div className="banner" role="status" data-testid={TEST_IDS.staleDraft}>
      <span>
        Restored your unsaved edits, made before {what} was changed elsewhere (Undo or an import).
        Saving them replaces that change.
      </span>
      <span className="toolbar-spacer" />
      <button type="button" className="btn" data-testid={TEST_IDS.discardDraft} onClick={onDiscard}>
        Discard
      </button>
    </div>
  );
}
