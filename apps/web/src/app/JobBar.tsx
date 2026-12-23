import { useMutation } from '@tanstack/react-query';
import { api } from '../api/client.ts';
import { useJobs } from './useJobs.ts';

export function JobBar() {
  const { data: jobs = [] } = useJobs();
  const cancel = useMutation({ mutationFn: api.cancelJob });
  const running = jobs.find((job) => job.status === 'running');
  const queued = jobs.filter((job) => job.status === 'queued').length;
  const latest = jobs[0];

  if (!running) {
    if (latest?.status !== 'failed') return null;
    return (
      <div className="jobbar jobbar-error" role="alert">
        {latest.label} 실패: {latest.error}
      </div>
    );
  }
  return (
    <div className="jobbar" role="status">
      <span className="jobbar-label">{running.label}</span>
      <progress {...(running.total !== null && { value: running.processed, max: Math.max(1, running.total) })} />
      <span>{running.total !== null ? `${running.processed} / ${running.total}` : running.message}</span>
      {queued > 0 && <span>대기 {queued}개</span>}
      <button onClick={() => cancel.mutate(running.id)}>취소</button>
    </div>
  );
}
