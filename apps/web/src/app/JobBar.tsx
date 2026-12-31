import { useMutation } from '@tanstack/react-query';
import { api } from '../api/client.ts';
import { useJobs } from './useJobs.ts';

/** 진행 중인 작업. 화면을 밀지 않도록 상단 메뉴 안에 보여준다. */
export function JobBar() {
  const { data: jobs = [] } = useJobs();
  const cancel = useMutation({ mutationFn: api.cancelJob });
  const running = jobs.find((job) => job.status === 'running');
  const queued = jobs.filter((job) => job.status === 'queued').length;
  if (!running) return null;
  return (
    <div className="jobbar" role="status">
      <span className="jobbar-label" title={running.label}>{running.label}</span>
      <progress {...(running.total !== null && { value: running.processed, max: Math.max(1, running.total) })} />
      <span className={running.total === null ? 'jobbar-label' : undefined}>
        {running.total !== null ? `${running.processed} / ${running.total}` : running.message}
      </span>
      {queued > 0 && <span className="jobbar-queued">대기 {queued}개</span>}
      <button onClick={() => cancel.mutate(running.id)}>취소</button>
    </div>
  );
}

/** 마지막 작업이 실패하면 이유를 읽을 수 있게 상단 메뉴 아래에 펼쳐 보여준다. */
export function JobError() {
  const { data: jobs = [] } = useJobs();
  const latest = jobs[0];
  if (latest?.status !== 'failed' || jobs.some((job) => job.status === 'running')) return null;
  return (
    <div className="jobbar-error" role="alert">
      {latest.label} 실패: {latest.error}
    </div>
  );
}
