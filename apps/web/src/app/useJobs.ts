import { useEffect } from 'react';
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { API, type Job, type JobType } from '@tvm/shared';
import { api } from '../api/client.ts';
import { queryKeys } from '../api/queries.ts';
import { mergeJobSnapshot } from '../components/jobs.ts';

const AFFECTED: Record<JobType, readonly (readonly string[])[]> = {
  scan: [queryKeys.folders, queryKeys.folderTree, queryKeys.groups, queryKeys.videos, queryKeys.duplicates],
  generate: [queryKeys.videos, queryKeys.duplicates, queryKeys.status],
  dedupe: [queryKeys.duplicates],
  faces: [queryKeys.people, queryKeys.videos, queryKeys.status],
  images: [queryKeys.setup, queryKeys.status],
};

function apply(client: QueryClient, job: Job): void {
  client.setQueryData<Job[]>(queryKeys.jobs, (jobs = []) => mergeJobSnapshot(jobs, job));
  if (job.finishedAt !== null) {
    for (const queryKey of AFFECTED[job.type]) void client.invalidateQueries({ queryKey });
  }
}

/** 앱에서 한 번만 호출한다. 다른 화면은 queryKeys.jobs를 useQuery로 읽는다. */
export function useJobEvents(): void {
  const client = useQueryClient();
  useEffect(() => {
    const events = new EventSource(API.jobEvents);
    // 연결이 끊긴 동안 놓친 변화를 다시 연결될 때 채운다.
    events.onopen = () => void client.invalidateQueries({ queryKey: queryKeys.jobs });
    events.onmessage = (event: MessageEvent<string>) => apply(client, JSON.parse(event.data) as Job);
    return () => events.close();
  }, [client]);
}

export const useJobs = () => useQuery({ queryKey: queryKeys.jobs, queryFn: api.jobs });
