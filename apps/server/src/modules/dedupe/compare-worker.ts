import { parentPort, workerData } from 'node:worker_threads';
import {
  type AmbiguousPair,
  type CompareOptions,
  type ConfirmedPair,
  type PackedDatasetBuffers,
  compareRow,
  unpackDataset,
} from './compare-core.ts';

interface WorkerPayload {
  buffers: PackedDatasetBuffers;
  cancelBuffer: SharedArrayBuffer;
  workerIndex: number;
  workerCount: number;
  options: CompareOptions;
}

const payload = workerData as WorkerPayload;
const cancelFlag = new Int32Array(payload.cancelBuffer);
const dataset = unpackDataset(payload.buffers);
const confirmed: ConfirmedPair[] = [];
const ambiguous: AmbiguousPair[] = [];

const PROGRESS_BATCH = 64;
const CANCEL_CHECK_INTERVAL = 8;
let batchRows = 0;
let cancelled = false;

for (let i = payload.workerIndex; i < dataset.count; i += payload.workerCount) {
  if ((batchRows & (CANCEL_CHECK_INTERVAL - 1)) === 0 && Atomics.load(cancelFlag, 0) !== 0) {
    cancelled = true;
    break;
  }
  compareRow(dataset, i, payload.options, confirmed, ambiguous);
  batchRows++;
  if (batchRows >= PROGRESS_BATCH) {
    parentPort?.postMessage({ type: 'progress', rows: batchRows });
    batchRows = 0;
  }
}

if (!cancelled) {
  parentPort?.postMessage({ type: 'done', rows: batchRows, confirmed, ambiguous });
}

