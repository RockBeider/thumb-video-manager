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

/** 필터 칸에서 고르는 조건. 검색어는 검색란에 그대로 보이므로 넣지 않는다. */
const PANEL_KEYS = ['folderId', 'groupId', 'personId', 'status'] as const;
export const NO_PANEL_FILTERS = { folderId: null, groupId: null, personId: null, status: null };

export const STATUS_LABELS: Record<VideoStatus, string> = { ok: '정상', error: '읽기 실패', missing: '사라진 영상' };

export const SORT_OPTIONS: { sort: VideoSort; order: Filters['order']; label: string }[] = [
  { sort: 'addedAt', order: 'desc', label: '최근 추가한 순' },
  { sort: 'addedAt', order: 'asc', label: '오래전 추가한 순' },
  { sort: 'fileName', order: 'asc', label: '파일 이름순' },
  { sort: 'fileName', order: 'desc', label: '파일 이름 역순' },
  { sort: 'sizeBytes', order: 'desc', label: '용량 큰 순' },
  { sort: 'sizeBytes', order: 'asc', label: '용량 작은 순' },
  { sort: 'durationSec', order: 'desc', label: '길이 긴 순' },
  { sort: 'durationSec', order: 'asc', label: '길이 짧은 순' },
];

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

/** 필터 칸에서 적용한 조건의 이름 */
export const panelFilters = (filters: Filters) => PANEL_KEYS.filter((key) => filters[key] !== null);

export const isFiltered = (filters: Filters): boolean => filters.search !== '' || panelFilters(filters).length > 0;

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
