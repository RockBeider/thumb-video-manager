/** 화면 간에 공유하는 react-query 키. 작업이 끝나면 app/useJobs.ts가 관련 키를 새로 고친다. */
export const queryKeys = {
  folders: ['folders'],
  videos: ['videos'],
  duplicates: ['duplicates'],
  settings: ['settings'],
  status: ['status'],
  jobs: ['jobs'],
} as const;
