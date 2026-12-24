import type { Job } from '@tvm/shared';

export interface LibraryJobs {
  scanning: boolean;
  generating: boolean;
  /** 공용 작업 표시줄에 나오지 않는 실패. 가장 최근에 끝난 작업만 본다. */
  problems: { id: string; text: string }[];
}

/** 영상별 생성 실패는 작업을 실패로 만들지 않고 결과 문구에만 남는다. */
export function hasFailures(job: Job): boolean {
  return job.type === 'generate' && Number(/실패 (\d+)/.exec(job.message ?? '')?.[1] ?? 0) > 0;
}

/** jobs는 최근 작업이 앞에 온다. */
export function summarizeJobs(jobs: Job[]): LibraryJobs {
  const active = (type: Job['type']) => jobs.some((job) => job.type === type && (job.status === 'running' || job.status === 'queued'));
  const problems: LibraryJobs['problems'] = [];

  // 작업 표시줄은 맨 앞 작업의 실패만 보여준다. 스캔 뒤에는 생성 작업이 붙어 스캔 실패가 가려진다.
  const scan = jobs.find((job) => job.type === 'scan' && job.finishedAt !== null);
  if (scan?.status === 'failed' && scan !== jobs[0]) problems.push({ id: scan.id, text: `${scan.label} 실패: ${scan.error}` });

  const generate = jobs.find((job) => job.type === 'generate' && job.finishedAt !== null);
  if (generate?.status === 'failed' && generate !== jobs[0]) {
    problems.push({ id: generate.id, text: `${generate.label} 실패: ${generate.error}` });
  } else if (generate?.status === 'done' && hasFailures(generate)) {
    problems.push({ id: generate.id, text: `${generate.label}: ${generate.message}` });
  }
  return { scanning: active('scan'), generating: active('generate'), problems };
}
