/** What the wizard remembers per session while the user is on another tab. */
import type { ReviewDecision } from '../../../../shared/dto';
import type { DestinationChoice, WizardStep } from './import-helpers';

export interface WizardMemory {
  step?: WizardStep;
  methodId?: number;
  decisions: ReviewDecision[];
  destination?: DestinationChoice;
  /** Keys (`parameterKey`) of the database parameters to replace; the others are skipped. */
  replaceParameters?: string[];
}

const memory = new Map<string, WizardMemory>();

export function getMemory(sessionId: string): WizardMemory {
  return memory.get(sessionId) ?? { decisions: [] };
}

export function patchMemory(sessionId: string, patch: Partial<WizardMemory>): WizardMemory {
  const next = { ...getMemory(sessionId), ...patch };
  memory.set(sessionId, next);
  return next;
}

export function forgetMemory(sessionId: string): void {
  memory.delete(sessionId);
}

const LAST_METHOD_KEY = 'lca.import.reviewMethod';

export function loadLastMethod(): number | undefined {
  try {
    const v = window.localStorage.getItem(LAST_METHOD_KEY);
    const n = v === null ? NaN : Number(v);
    return Number.isInteger(n) ? n : undefined;
  } catch {
    return undefined;
  }
}

export function saveLastMethod(id: number): void {
  try {
    window.localStorage.setItem(LAST_METHOD_KEY, String(id));
  } catch {
    // Storage may be unavailable; the choice just is not remembered.
  }
}
