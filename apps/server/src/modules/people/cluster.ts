import { Worker } from 'node:worker_threads';
import { averageLinkage, type LinkageInput } from './linkage.ts';

/** 이보다 많으면 서버가 멈추지 않도록 다른 스레드에서 묶는다. */
const WORKER_MIN_ITEMS = 400;

export function pack(vectors: readonly Float32Array[]): Float32Array {
  const dim = vectors[0]?.length ?? 0;
  const packed = new Float32Array(vectors.length * dim);
  for (const [i, vector] of vectors.entries()) packed.set(vector, i * dim);
  return packed;
}

export async function cluster(input: LinkageInput, signal: AbortSignal): Promise<number[][]> {
  signal.throwIfAborted();
  if (input.weights.length < WORKER_MIN_ITEMS) return averageLinkage(input);
  const worker = new Worker(new URL('./linkage-worker.ts', import.meta.url), { workerData: input, execArgv: [] });
  try {
    return await new Promise<number[][]>((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason as Error), { once: true });
      worker.once('message', resolve);
      worker.once('error', reject);
      worker.once('exit', () => reject(new Error('인물 묶기가 비정상 종료되었습니다.')));
    });
  } finally {
    await worker.terminate();
  }
}
