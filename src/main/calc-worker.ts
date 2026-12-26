/** Entry of the calculation worker thread (bundled as `.vite/build/calc-worker.cjs`). */
import { parentPort, workerData } from 'node:worker_threads';
import type { ScanInit, WorkerInit } from './calc/protocol';
import { runWorker } from './calc/worker';

if (!parentPort) throw new Error('calc-worker must run as a worker thread');
runWorker(parentPort, workerData as WorkerInit | ScanInit);
