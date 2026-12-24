import { keepPreviousData, useQueries, useQuery, type QueryClient } from '@tanstack/react-query';
import type { VideoAssets, VideoItem, VideoListQuery, VideoListResult } from '@tvm/shared';
import { api } from '../../api/client.ts';
import { queryKeys } from '../../api/queries.ts';
import { PAGE_SIZE } from './layout.ts';

/** 생성 작업은 오래 걸리고 끝나야 목록이 갱신되므로, 도는 동안 보이는 페이지를 직접 새로 고친다. */
const REFRESH_MS = 5000;

const LIST_KEY = [...queryKeys.videos, 'list'];
export const detailKey = (id: number) => [...queryKeys.videos, 'detail', id];
export const candidatesKey = (id: number) => [...queryKeys.videos, 'candidates', id];

const pageOptions = (query: VideoListQuery, page: number) => ({
  queryKey: [...LIST_KEY, query, page],
  queryFn: () => api.videos({ ...query, offset: page * PAGE_SIZE, limit: PAGE_SIZE }),
});

export function useVideoPages(query: VideoListQuery, pages: readonly number[], jobs: { scanning: boolean; generating: boolean }) {
  // 전체 개수가 필요하므로 첫 페이지는 항상 구독한다. 조건이 바뀌면 새 결과가 올 때까지 이전 결과를 보여준다.
  const head = useQuery({
    ...pageOptions(query, 0),
    placeholderData: keepPreviousData,
    refetchInterval: ({ state }) =>
      (jobs.generating && pages.includes(0)) || (jobs.scanning && state.data?.total === 0) ? REFRESH_MS : false,
  });
  const others = head.isPlaceholderData ? [] : pages.filter((page) => page > 0);
  const rest = useQueries({
    queries: others.map((page) => ({ ...pageOptions(query, page), refetchInterval: jobs.generating ? REFRESH_MS : (false as const) })),
  });

  const loaded = new Map<number, VideoItem[]>();
  if (head.data) loaded.set(0, head.data.items);
  for (const [i, page] of others.entries()) {
    const items = rest[i]?.data?.items;
    if (items) loaded.set(page, items);
  }

  return {
    total: head.data?.total ?? null,
    isStale: head.isPlaceholderData,
    error: head.error ?? rest.find((page) => page.error)?.error ?? null,
    retry: () => {
      for (const page of [head, ...rest]) if (page.isError) void page.refetch();
    },
    itemAt: (index: number): VideoItem | undefined => loaded.get(Math.floor(index / PAGE_SIZE))?.[index % PAGE_SIZE],
    find: (id: number): { index: number; video: VideoItem } | null => {
      for (const [page, items] of loaded) {
        const i = items.findIndex((video) => video.id === id);
        if (i >= 0) return { index: page * PAGE_SIZE + i, video: items[i]! };
      }
      return null;
    },
  };
}

/** 서버가 한 번에 주는 최대 개수 */
const MAX_LIMIT = 500;

/** 화면에 불러오지 않은 카드까지 포함해, 목록의 from번째부터 to번째까지 영상 번호를 구한다. */
export async function fetchIds(query: VideoListQuery, from: number, to: number): Promise<number[]> {
  const ids: number[] = [];
  for (let offset = from; offset <= to; offset += MAX_LIMIT) {
    const { items } = await api.videos({ ...query, offset, limit: Math.min(MAX_LIMIT, to - offset + 1) });
    ids.push(...items.map((video) => video.id));
  }
  return ids;
}

/** 커버를 바꾼 결과를 다시 요청하지 않고 목록과 상세에 반영한다. */
export function applyAssets(client: QueryClient, id: number, assets: VideoAssets): void {
  client.setQueryData<VideoItem>(detailKey(id), (video) => video && { ...video, assets });
  client.setQueriesData<VideoListResult>({ queryKey: LIST_KEY }, (list) =>
    list?.items.some((video) => video.id === id)
      ? { ...list, items: list.items.map((video) => (video.id === id ? { ...video, assets } : video)) }
      : list,
  );
  void client.invalidateQueries({ queryKey: queryKeys.duplicates });
}
