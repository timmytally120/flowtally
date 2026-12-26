import type { MessagePort } from 'node:worker_threads';
import { CalcFailure, CalcJob, scanParameters } from './job';
import type { FromScan, FromWorker, ScanInit, ToWorker, WorkerInit } from './protocol';

/**
 * The worker side: runs the calculation, reports progress, then answers result queries until main
 * terminates the thread (cancel, eviction or quit). A parameter scan answers once and ends.
 */
export function runWorker(port: MessagePort, init: WorkerInit | ScanInit): void {
  if ('task' in init) {
    let reply: FromScan;
    try {
      reply = { ok: true, parameters: scanParameters(init) };
    } catch (e) {
      reply = { ok: false, message: (e as Error).message };
    }
    port.postMessage(reply);
    return;
  }
  const post = (m: FromWorker) => port.postMessage(m);
  let job: CalcJob;
  try {
    job = CalcJob.run(init, (stage, fraction, set) =>
      post({ type: 'progress', stage, fraction, ...(set && { set }) }),
    );
  } catch (e) {
    post({
      type: 'failed',
      message: (e as Error).message,
      diagnostics: e instanceof CalcFailure ? e.diagnostics : [],
    });
    return;
  }
  port.on('message', (m: ToWorker) => {
    if (m.type !== 'query') return;
    try {
      post({ type: 'reply', qid: m.qid, ok: true, value: job.query(m.query) });
    } catch (e) {
      post({ type: 'reply', qid: m.qid, ok: false, message: (e as Error).message });
    }
  });
  post({ type: 'done', summary: job.summary });
}
