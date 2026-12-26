/** Entry of the import worker thread (bundled as `.vite/build/import-worker.cjs`). */
import { parentPort, workerData } from 'node:worker_threads';
import type { WorkerInit } from './import/protocol';
import { runImportWorker } from './import/worker';

if (!parentPort) throw new Error('import-worker must run as a worker thread');
runImportWorker(parentPort, workerData as WorkerInit);
