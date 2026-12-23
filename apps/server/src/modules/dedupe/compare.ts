import { availableParallelism } from 'node:os';
import { Worker } from 'node:worker_threads';
import type { JobContext } from '../../core/contracts.ts';
import {
  type AmbiguousPair,
  type CompareOptions,
  type ConfirmedPair,
  type PackedDatasetBuffers,
  type SimilarVideoInput,
  compareRow,
  packDataset,
} from './compare-core.ts';
import { pairKey } from './grouping.ts';

const WORKER_MIN_VIDEOS = 200;
const MAIN_CHUNK_ROWS = 16;

export interface CompareResult {
  confirmed: ConfirmedPair[];
  ambiguous: AmbiguousPair[];
}

interface WorkerMessage {
  type: 'progress' | 'done';
  rows: number;
  confirmed?: ConfirmedPair[];
  ambiguous?: AmbiguousPair[];
}

export async function compareSimilarVideos(
  videos: readonly SimilarVideoInput[],
  options: { threshold: number; ignoredPairs?: ReadonlySet<string>; forceWorker?: boolean },
  ctx: JobContext,
): Promise<CompareResult> {
  if (videos.length < 2) return { confirmed: [], ambiguous: [] };

  const ambiguousLow =
    options.threshold <= 0.65
      ? Math.max(0.55, options.threshold - 0.1)
      : Math.max(0.65, Math.min(options.threshold, options.threshold - 0.22));
  const compareOptions: CompareOptions = { threshold: options.threshold, ambiguousLow };
  const { dataset, buffers } = packDataset(videos);

  let raw: CompareResult;
  if (videos.length < WORKER_MIN_VIDEOS && !options.forceWorker) {
    raw = await compareOnMainThread(dataset, compareOptions, ctx);
  } else {
    raw = await compareWithWorkers(buffers, compareOptions, ctx);
  }

  const ignored = options.ignoredPairs;
  if (!ignored || ignored.size === 0) return raw;
  return {
    confirmed: raw.confirmed.filter((pair) => !ignored.has(pairKey(pair.videoA, pair.videoB))),
    ambiguous: raw.ambiguous.filter((pair) => !ignored.has(pairKey(pair.videoA, pair.videoB))),
  };
}

async function compareOnMainThread(
  dataset: ReturnType<typeof packDataset>['dataset'],
  options: CompareOptions,
  ctx: JobContext,
): Promise<CompareResult> {
  const confirmed: ConfirmedPair[] = [];
  const ambiguous: AmbiguousPair[] = [];
  for (let i = 0; i < dataset.count; i++) {
    if (i % MAIN_CHUNK_ROWS === 0) {
      ctx.signal.throwIfAborted();
      ctx.progress({ processed: i, total: dataset.count });
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    compareRow(dataset, i, options, confirmed, ambiguous);
  }
  ctx.progress({ processed: dataset.count, total: dataset.count });
  return { confirmed, ambiguous };
}

async function compareWithWorkers(
  buffers: PackedDatasetBuffers,
  options: CompareOptions,
  ctx: JobContext,
): Promise<CompareResult> {
  ctx.signal.throwIfAborted();
  const workerCount = Math.min(4, Math.max(1, availableParallelism() - 1));
  const cancelBuffer = new SharedArrayBuffer(4);
  const cancelFlag = new Int32Array(cancelBuffer);
  const workerUrl = new URL('./compare-worker.ts', import.meta.url);

  const workers: Worker[] = [];
  const confirmed: ConfirmedPair[] = [];
  const ambiguous: AmbiguousPair[] = [];
  let doneRows = 0;
  let finishedWorkers = 0;
  let settled = false;

  const terminateAll = () => {
    Atomics.store(cancelFlag, 0, 1);
    for (const worker of workers) {
      void worker.terminate();
    }
  };

  return await new Promise<CompareResult>((resolve, reject) => {
    const cleanup = () => {
      ctx.signal.removeEventListener('abort', onAbort);
    };
    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      terminateAll();
      reject(error);
    };
    const onAbort = () => {
      fail(ctx.signal.reason ?? new Error('취소됨'));
    };

    ctx.signal.addEventListener('abort', onAbort, { once: true });

    for (let workerIndex = 0; workerIndex < workerCount; workerIndex++) {
      const worker = new Worker(workerUrl, {
        workerData: { buffers, cancelBuffer, workerIndex, workerCount, options },
        // Node 24 TypeScript 직접 실행 환경에서 부모 인자를 물려받지 않게 비운다.
        execArgv: [],
      });
      workers.push(worker);

      worker.on('message', (message: WorkerMessage) => {
        if (settled) return;
        doneRows += message.rows;
        ctx.progress({ processed: Math.min(doneRows, buffers.count), total: buffers.count });
        if (message.type === 'done') {
          if (message.confirmed) confirmed.push(...message.confirmed);
          if (message.ambiguous) ambiguous.push(...message.ambiguous);
          finishedWorkers++;
          if (finishedWorkers === workerCount) {
            settled = true;
            cleanup();
            resolve({ confirmed, ambiguous });
          }
        }
      });

      worker.on('error', fail);
      worker.on('exit', (code) => {
        if (!settled && code !== 0) {
          fail(new Error(`비교 워커가 비정상 종료되었습니다 (코드 ${code})`));
        }
      });
    }
  });
}

