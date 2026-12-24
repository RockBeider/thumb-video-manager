import type { Job } from '@tvm/shared';

/** 작업 스냅샷을 병합할 때 이미 더 앞선 상태(running, 종료 상태)를 오래된 응답으로 덮어쓰지 않는다. */
export function mergeJobSnapshot(prev: readonly Job[], incoming: Job): Job[] {
  const rank = (job: Job): number => {
    if (job.finishedAt !== null || job.status === 'done' || job.status === 'failed' || job.status === 'cancelled') {
      return 3;
    }
    if (job.status === 'running') return 2;
    return 1;
  };
  const index = prev.findIndex((item) => item.id === incoming.id);
  if (index === -1) return [incoming, ...prev];
  const existing = prev[index]!;
  if (rank(incoming) < rank(existing)) return [...prev];
  const next = [...prev];
  next[index] = incoming;
  return next;
}
