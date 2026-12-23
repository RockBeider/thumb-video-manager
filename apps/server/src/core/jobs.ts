import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { API, type Job } from '@tvm/shared';
import type { JobContext, JobQueue } from './contracts.ts';
import { HttpError } from './errors.ts';

const KEEP_FINISHED = 50;

interface Entry {
  job: Job;
  key: string | undefined;
  controller: AbortController;
  run: (ctx: JobContext) => Promise<void>;
}

const isFinished = (job: Job) => job.status !== 'queued' && job.status !== 'running';

/** 작업을 한 번에 하나씩 순서대로 실행한다. 작업 내부의 병렬화는 각 작업이 맡는다. */
export function createJobQueue(): JobQueue {
  const entries = new Map<string, Entry>();
  const listeners = new Set<(job: Job) => void>();
  let pumping: Promise<void> | null = null;

  const emit = (job: Job) => {
    for (const listener of listeners) listener({ ...job });
  };

  const finish = (entry: Entry, status: Job['status'], error: string | null = null) => {
    Object.assign(entry.job, { status, error, finishedAt: Date.now() });
    emit(entry.job);
    const finished = [...entries.values()].filter((e) => isFinished(e.job));
    for (const old of finished.slice(0, -KEEP_FINISHED)) entries.delete(old.job.id);
  };

  const pump = async () => {
    // enqueue가 작업을 반환한 뒤에 실행이 시작되도록 한 틱 미룬다.
    await Promise.resolve();
    let entry: Entry | undefined;
    while ((entry = [...entries.values()].find((e) => e.job.status === 'queued'))) {
      const { job, controller, run } = entry;
      job.status = 'running';
      emit(job);
      try {
        await run({
          signal: controller.signal,
          progress(update) {
            Object.assign(job, update);
            emit(job);
          },
        });
        finish(entry, controller.signal.aborted ? 'cancelled' : 'done');
      } catch (error) {
        if (controller.signal.aborted) finish(entry, 'cancelled');
        else finish(entry, 'failed', error instanceof Error ? error.message : String(error));
      }
    }
    pumping = null;
  };

  return {
    enqueue(type, label, run, key) {
      const same = key && [...entries.values()].find((e) => e.key === key && !isFinished(e.job) && !e.controller.signal.aborted);
      if (same) return { ...same.job };
      const job: Job = {
        id: randomUUID(),
        type,
        label,
        status: 'queued',
        processed: 0,
        total: null,
        message: null,
        error: null,
        createdAt: Date.now(),
        finishedAt: null,
      };
      entries.set(job.id, { job, key, controller: new AbortController(), run });
      emit(job);
      const snapshot = { ...job };
      pumping ??= pump();
      return snapshot;
    },
    list: () => [...entries.values()].map((e) => ({ ...e.job })).reverse(),
    cancel(id) {
      const entry = entries.get(id);
      if (!entry || isFinished(entry.job)) return false;
      entry.controller.abort(new Error('취소됨'));
      if (entry.job.status === 'queued') finish(entry, 'cancelled');
      return true;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async idle() {
      while (pumping) await pumping;
    },
  };
}

export function registerJobRoutes(app: FastifyInstance, jobs: JobQueue): void {
  app.get(API.jobs, () => jobs.list());

  app.post<{ Params: { id: string } }>('/api/jobs/:id/cancel', (request) => {
    if (!jobs.cancel(request.params.id)) throw new HttpError(404, '취소할 수 있는 작업이 아닙니다.');
    return { ok: true };
  });

  const streams = new Set<() => void>();
  app.addHook('preClose', async () => {
    for (const close of streams) close();
  });
  app.get(API.jobEvents, (request, reply) => {
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.write(': connected\n\n');
    const unsubscribe = jobs.subscribe((job) => res.write(`data: ${JSON.stringify(job)}\n\n`));
    const heartbeat = setInterval(() => res.write(': ping\n\n'), 25_000);
    const close = () => {
      clearInterval(heartbeat);
      unsubscribe();
      streams.delete(close);
      res.end();
    };
    streams.add(close);
    request.raw.on('close', close);
  });
}
