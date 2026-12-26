export type AnswerSegment<P> = { type: 'text'; text: string } | { type: 'process'; process: P };

const PROCESS_REF = /\[\[process:(\d+)\]\]/g;

/**
 * Split an answer on `[[process:ID]]`. Ids the lookup doesn't know (not returned by a tool this
 * run) become plain text, so the model can't link to arbitrary rows.
 */
export function parseAnswer<P>(
  text: string,
  lookup: (id: number) => P | undefined,
): { segments: AnswerSegment<P>[]; processes: P[] } {
  const segments: AnswerSegment<P>[] = [];
  const processes: P[] = [];
  const pushText = (t: string): void => {
    if (!t) return;
    const last = segments[segments.length - 1];
    if (last && last.type === 'text') last.text += t;
    else segments.push({ type: 'text', text: t });
  };
  let at = 0;
  for (const m of text.matchAll(PROCESS_REF)) {
    pushText(text.slice(at, m.index));
    at = m.index + m[0].length;
    const p = lookup(Number(m[1]));
    if (p === undefined) {
      pushText('(unlisted process)');
      continue;
    }
    segments.push({ type: 'process', process: p });
    if (!processes.includes(p)) processes.push(p);
  }
  pushText(text.slice(at));
  return { segments, processes };
}
