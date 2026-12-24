import type { QueryClient } from '@tanstack/react-query';

/** 화면 간에 공유하는 react-query 키. 작업이 끝나면 app/useJobs.ts가 관련 키를 새로 고친다. */
export const queryKeys = {
  folders: ['folders'],
  folderTree: ['folderTree'],
  groups: ['groups'],
  videos: ['videos'],
  duplicates: ['duplicates'],
  settings: ['settings'],
  status: ['status'],
  jobs: ['jobs'],
} as const;

/** 그룹 이름이나 소속이 바뀐 뒤 호출한다. 그룹으로 거른 목록도 달라진다. */
export const invalidateGroups = (client: QueryClient) =>
  Promise.all([queryKeys.groups, queryKeys.videos, queryKeys.duplicates].map((queryKey) => client.invalidateQueries({ queryKey })));
