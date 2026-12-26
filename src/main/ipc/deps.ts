import type { IpcEvent, IpcEvents } from '../../shared/ipc';
import type { AiService } from '../ai/service';
import type { CalcService } from '../calc/service';
import type { ImportService } from '../import/service';
import type { EditHistory } from '../services/edit-history';
import type { WriteGate } from '../services/write-gate';
import type { AppSession } from '../session';
import type { FileLog } from '../support/log';
import type { TrustedSender } from './handle';

/** What every handler group gets. Handlers read `session.database` per call (it can change). */
export interface HandlerDeps {
  readonly session: AppSession;
  readonly calc: CalcService;
  readonly imports: ImportService;
  /** The "Find & map data" assistant (holds the key; never hands it out). */
  readonly ai: AiService;
  readonly history: EditHistory;
  /** Closed while an import worker writes; user writes on the main connection are refused. */
  readonly gate: WriteGate;
  /** Accepts only calls from the top frame of an app window showing the app's page. */
  readonly isTrustedSender: TrustedSender;
  /** Sends a main → renderer event to the app's windows. */
  readonly emit: <E extends IpcEvent>(event: E, payload: IpcEvents[E]) => void;
  /**
   * Unpackaged test runs (`FLOWTALLY_USER_DATA`): file paths may come from the renderer
   * (`db:open`, `results:export`, `import:preview`, `templates:save`) instead of a native dialog.
   * Always false when packaged.
   */
  readonly testMode: boolean;
  /** Folder holding `templates/` (`process.resourcesPath` when packaged). */
  readonly resourcesDir: string;
  /** The main log (`<logs>/main.log`); renderer errors are written to it. */
  readonly log: FileLog;
}
