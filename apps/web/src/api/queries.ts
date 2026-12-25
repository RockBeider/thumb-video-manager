import type { QueryClient } from '@tanstack/react-query';
import type { SuggestionKind } from '@tvm/shared';

/** 화면 간에 공유하는 react-query 키. 작업이 끝나면 app/useJobs.ts가 관련 키를 새로 고친다. */
export const queryKeys = {
  folders: ['folders'],
  folderTree: ['folderTree'],
  groups: ['groups'],
  videos: ['videos'],
  duplicates: ['duplicates'],
  people: ['people'],
  settings: ['settings'],
  status: ['status'],
  setup: ['setup'],
  jobs: ['jobs'],
} as const;

/** 그룹 이름이나 소속이 바뀐 뒤 호출한다. 그룹으로 거른 목록도 달라진다. */
export const invalidateGroups = (client: QueryClient) =>
  Promise.all([queryKeys.groups, queryKeys.videos, queryKeys.duplicates].map((queryKey) => client.invalidateQueries({ queryKey })));

export const personKey = (id: number) => [...queryKeys.people, 'detail', id];
export const suggestionsKey = (kind: SuggestionKind, limit: number) => [...queryKeys.people, 'suggestions', kind, limit];

/** 인물이나 얼굴이 바뀐 뒤 호출한다. goneId는 방금 없어진 인물로, 화면을 떠나는 동안 다시 요청하지 않는다. */
export const invalidatePeople = (client: QueryClient, goneId?: number) => {
  const isGone = (key: readonly unknown[]) => goneId !== undefined && key[1] === 'detail' && key[2] === goneId;
  void client.invalidateQueries({ queryKey: queryKeys.people, predicate: ({ queryKey }) => isGone(queryKey), refetchType: 'none' });
  return Promise.all([
    client.invalidateQueries({ queryKey: queryKeys.people, predicate: ({ queryKey }) => !isGone(queryKey) }),
    ...[queryKeys.videos, queryKeys.status].map((queryKey) => client.invalidateQueries({ queryKey })),
  ]);
};
