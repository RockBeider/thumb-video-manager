import type { GroupFilter, VideoListQuery, VideoSort, VideoStatus } from '@tvm/shared';

export interface Filters {
  search: string;
  folderId: number | null;
  groupId: GroupFilter | null;
  personId: number | null;
  status: VideoStatus | null;
  sort: VideoSort;
  order: 'asc' | 'desc';
}

export const DEFAULT_FILTERS: Filters = { search: '', folderId: null, groupId: null, personId: null, status: null, sort: 'addedAt', order: 'desc' };

const STATUSES: readonly VideoStatus[] = ['ok', 'error', 'missing'];
const SORTS: readonly VideoSort[] = ['addedAt', 'fileName', 'sizeBytes', 'durationSec'];

const pick = <T extends string>(allowed: readonly T[], value: string | null): T | null =>
  allowed.find((item) => item === value) ?? null;

export function parseId(value: string | null): number | null {
  const id = value && /^[1-9]\d*$/.test(value) ? Number(value) : NaN;
  return Number.isSafeInteger(id) ? id : null;
}

/** 주소를 직접 고쳐 잘못된 값이 들어와도 기본값으로 동작한다. */
export function parseFilters(params: URLSearchParams): Filters {
  return {
    search: params.get('search')?.trim() ?? '',
    folderId: parseId(params.get('folderId')),
    groupId: params.get('groupId') === 'none' ? 'none' : parseId(params.get('groupId')),
    personId: parseId(params.get('personId')),
    status: pick(STATUSES, params.get('status')),
    sort: pick(SORTS, params.get('sort')) ?? DEFAULT_FILTERS.sort,
    order: pick(['asc', 'desc'], params.get('order')) ?? DEFAULT_FILTERS.order,
  };
}

/** 기본값은 주소에서 생략하고, 필터가 아닌 쿼리는 그대로 둔다. */
export function applyFilters(params: URLSearchParams, patch: Partial<Filters>): URLSearchParams {
  const next = new URLSearchParams(params);
  for (const [key, value] of Object.entries({ ...parseFilters(params), ...patch })) {
    if (value === DEFAULT_FILTERS[key as keyof Filters]) next.delete(key);
    else next.set(key, String(value));
  }
  return next;
}

export function withVideo(params: URLSearchParams, id: number | null): URLSearchParams {
  const next = new URLSearchParams(params);
  if (id === null) next.delete('video');
  else next.set('video', String(id));
  return next;
}

export const isFiltered = ({ search, folderId, groupId, personId, status }: Filters): boolean =>
  search !== '' || folderId !== null || groupId !== null || personId !== null || status !== null;

export function toListQuery({ search, folderId, groupId, personId, status, sort, order }: Filters): VideoListQuery {
  return {
    sort,
    order,
    ...(search && { search }),
    ...(folderId !== null && { folderId }),
    ...(groupId !== null && { groupId }),
    ...(personId !== null && { personId }),
    ...(status && { status }),
  };
}
