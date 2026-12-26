import type {
  AiActivityItem,
  AiCheckedProposal,
  AiFeature,
  AiRunStatus,
} from '../../../shared/dto';

/** One line of answer text: a paragraph line, a list item or a blank line. */
export interface TextLine {
  kind: 'line' | 'item' | 'blank';
  text: string;
}

/** The text after a list marker ("- ", "* ", "1. "), or undefined when the line has none. */
export function stripBullet(line: string): string | undefined {
  const m = /^\s*(?:[-*]|\d+[.)])\s+([\s\S]*)$/.exec(line);
  return m ? m[1] : undefined;
}

/** Splits answer text into lines, turning "- x", "* x" and "1. x" lines into list items. */
export function splitLines(text: string): TextLine[] {
  const out: TextLine[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === '') {
      out.push({ kind: 'blank', text: '' });
      continue;
    }
    const m = /^(?:[-*]|\d+[.)])\s+(.*)$/.exec(line);
    out.push(m ? { kind: 'item', text: m[1] ?? '' } : { kind: 'line', text: line });
  }
  return out;
}

export function featureLabel(f: AiFeature): string {
  switch (f) {
    case 'suggest':
      return 'Import suggestions';
    case 'search':
      return 'Search';
    case 'equivalents':
      return 'Equivalents';
    case 'map-gaps':
      return 'Map a method';
  }
}

/** A line to show when a run did not end normally; empty for `ok`. */
export function statusMessage(status: AiRunStatus | 'running', message?: string): string {
  const extra = message ? ` ${message}` : '';
  switch (status) {
    case 'ok':
      return '';
    case 'running':
      return 'Still running.';
    case 'cancelled':
      return 'Cancelled. Nothing was saved.';
    case 'refused':
      return `The model declined to answer.${extra}`;
    case 'limit':
      return `The run stopped at its limit, so the answer may be incomplete.${extra}`;
    case 'error':
      return message ?? 'The run failed.';
  }
}

export function statusLabel(status: AiRunStatus | 'running'): string {
  switch (status) {
    case 'ok':
      return 'Done';
    case 'running':
      return 'Running';
    case 'cancelled':
      return 'Cancelled';
    case 'refused':
      return 'Declined';
    case 'limit':
      return 'Hit a limit';
    case 'error':
      return 'Failed';
  }
}

/** `CO2 (air) → Carbon dioxide (air/low pop.)`. */
export function proposalSummary(p: AiCheckedProposal): string {
  const flow = (f: AiCheckedProposal['source']) => `${f.name} (${f.context || 'no compartment'})`;
  return `${flow(p.source)} → ${flow(p.target)}`;
}

export function confidenceText(c: number): string {
  return `${Math.round(Math.min(1, Math.max(0, c)) * 100)}% confident`;
}

/** `factor 2 · proxy · 80% confident`. */
export function proposalDetail(p: {
  factor?: number;
  condition?: string;
  confidence?: number;
}): string {
  const parts: string[] = [];
  if (p.factor !== undefined) parts.push(`factor ${p.factor}`);
  if (p.condition !== undefined) parts.push(p.condition === '~' ? 'proxy' : 'same substance');
  if (p.confidence !== undefined) parts.push(confidenceText(p.confidence));
  return parts.join(' · ');
}

/** `2026-10-14 09:30` from an ISO time; the input unchanged when it does not parse. */
export function whenText(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function decisionText(p: { decision?: string; decidedBy?: string; decidedAt?: string }) {
  if (!p.decision) return 'Waiting for a decision';
  const who = p.decidedBy ? ` by ${p.decidedBy}` : '';
  const when = p.decidedAt ? ` on ${whenText(p.decidedAt)}` : '';
  return `${p.decision.charAt(0).toUpperCase()}${p.decision.slice(1)}${who}${when}`;
}

/** The activity row's head: feature and model. */
export function activityTitle(i: AiActivityItem): string {
  return `${featureLabel(i.feature)} · ${i.model}`;
}
