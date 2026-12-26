import type { MessagePort } from 'node:worker_threads';
import { isAbortError } from '../services/downloads/download-file';
import { ImportSession, methodCoverage, seedRules } from './job';
import type { FromWorker, QueryResult, ToWorker, WorkerInit, WorkerQuery } from './protocol';

/** Progress messages at most this often (the importers report per record). */
const PROGRESS_MS = 150;

function throttled(post: (m: FromWorker) => void, phase: 'reading' | 'saving') {
  let last = 0;
  return (fraction: number | undefined) => {
    const now = Date.now();
    if (now - last < PROGRESS_MS) return;
    last = now;
    post({ type: 'progress', phase, ...(fraction !== undefined && { fraction }) });
  };
}

/**
 * The worker side: a wizard session (preview, queries, one commit) or a one-shot rule seeding.
 * Main terminates the thread once it has the outcome.
 */
export function runImportWorker(port: MessagePort, init: WorkerInit): void {
  const post = (m: FromWorker) => port.postMessage(m);
  const abort = new AbortController();
  const fail = (e: unknown) => {
    if (isAbortError(e) || abort.signal.aborted) post({ type: 'cancelled' });
    else post({ type: 'failed', message: (e as Error).message });
  };

  if (init.kind === 'seed') {
    try {
      post({ type: 'seeded', result: seedRules(init.dbPath, init.files) });
    } catch (e) {
      fail(e);
    }
    return;
  }

  if (init.kind === 'coverage') {
    try {
      const { coverage, descriptors } = methodCoverage(init.dbPath, init.methodId, init.libraryId);
      post({ type: 'coverage', result: coverage, descriptors });
    } catch (e) {
      fail(e);
    }
    return;
  }

  let session: ImportSession | undefined;
  let committing = false;

  const answer = (query: WorkerQuery): QueryResult[WorkerQuery['kind']] => {
    if (!session) throw new Error('The file is still being read');
    if (committing) throw new Error('The import is being saved');
    switch (query.kind) {
      case 'review':
        return session.reviewFor(query.methodId);
      case 'targets':
        return session.targets(query.text, query.limit);
      case 'replacements':
        return session.replacements(query.library);
      case 'databaseParameters':
        return session.databaseParameterConflicts();
      case 'aiRows':
        return session.aiRows(query.methodId, query.keys);
      case 'aiCheck':
        return session.aiCheck(query.methodId, query.proposals);
      case 'aiAttach':
        return session.aiAttach(query.methodId, query.proposals);
    }
  };

  port.on('message', (m: ToWorker) => {
    switch (m.type) {
      case 'cancel':
        abort.abort();
        if (!committing && session) {
          session.close();
          post({ type: 'cancelled' });
        }
        return;
      case 'query':
        try {
          post({ type: 'reply', qid: m.qid, ok: true, value: answer(m.query) });
        } catch (e) {
          post({ type: 'reply', qid: m.qid, ok: false, message: (e as Error).message });
        }
        return;
      case 'commit': {
        if (!session || committing) {
          post({ type: 'failed', message: 'There is nothing to import' });
          return;
        }
        committing = true;
        const s = session;
        s.commit(m.request, {
          signal: abort.signal,
          onProgress: throttled(post, 'saving'),
        })
          .then((result) => post({ type: 'committed', result }))
          .catch(fail)
          .finally(() => s.close());
        return;
      }
    }
  });

  ImportSession.open(init, { signal: abort.signal, onProgress: throttled(post, 'reading') })
    .then((s) => {
      if (abort.signal.aborted) {
        s.close();
        post({ type: 'cancelled' });
        return;
      }
      session = s;
      post({ type: 'previewed', preview: s.preview });
    })
    .catch(fail);
}
