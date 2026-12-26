import { useState } from 'react';
import { useNavigate } from 'react-router';
import type { CalcRequest } from '../../../shared/dto';
import { LINKS, TEST_IDS } from '../../../shared/testids';
import { useToasts } from '../../components/Toasts';
import { useAppState } from '../../lib/app-state';

/** Runs the same calculation again and opens it, for a result that is no longer kept. */
export function CalculateAgain({ request, primary }: { request: CalcRequest; primary?: boolean }) {
  const app = useAppState();
  const navigate = useNavigate();
  const toasts = useToasts();
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      void navigate(LINKS.result(await app.runCalc(request)));
    } catch (e) {
      toasts.error(e, 'Calculate again');
      setBusy(false);
    }
  };
  return (
    <button
      type="button"
      className={primary ? 'btn btn-primary' : 'btn'}
      data-testid={TEST_IDS.calculateAgain}
      disabled={busy}
      onClick={() => void run()}
      title="Same products, method and choices, with the data as it is saved now"
    >
      Calculate again
    </button>
  );
}
