import type {
  DuplicateGroup,
  DuplicateKind,
  DuplicateMember,
  Job,
  TrashResult,
  VideoItem,
} from '@tvm/shared';
import { formatDuration } from '../../components/format.ts';

export type DuplicateFilter = 'all' | DuplicateKind;

export type DuplicatesViewState =
  | 'loading'
  | 'error'
  | 'running-empty'
  | 'before-check'
  | 'empty-filter'
  | 'empty'
  | 'list';

export type ComparisonMetric =
  | 'resolution'
  | 'sizeBytes'
  | 'duration'
  | 'codec'
  | 'bitRate'
  | 'similarity';

export type HighlightKind = 'normal' | 'diff' | 'best';

export type MetricHighlights = Record<ComparisonMetric, HighlightKind>;

export interface GroupSelectionState {
  selectedCount: number;
  remainingCount: number;
  totalCount: number;
  selectedBytes: number;
  allSelected: boolean;
  canTrash: boolean;
  message: string | null;
}

export interface ValidTrashPlan {
  ok: true;
  reason: 'ok';
  blockedGroupIds: [];
  videos: VideoItem[];
  ids: number[];
  totalBytes: number;
  message: null;
}

export interface BlockedTrashPlan {
  ok: false;
  reason: 'empty' | 'all-selected';
  blockedGroupIds: number[];
  videos: VideoItem[];
  ids: number[];
  totalBytes: number;
  message: string;
}

export type TrashPlan = ValidTrashPlan | BlockedTrashPlan;

export interface TrashedItemSummary {
  id: number;
  fileName: string;
  path: string | null;
  sizeBytes: number;
}

export interface FailedItemSummary {
  id: number;
  fileName: string;
  path: string | null;
  reason: string;
}

export interface TrashOutcome {
  trashed: TrashedItemSummary[];
  trashedCount: number;
  trashedBytes: number;
  failed: FailedItemSummary[];
  failedCount: number;
}

export interface GroupComparison {
  byVideoId: ReadonlyMap<number, MetricHighlights>;
  diffMetrics: ReadonlySet<ComparisonMetric>;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

function defaultHighlights(): MetricHighlights {
  return {
    resolution: 'normal',
    sizeBytes: 'normal',
    duration: 'normal',
    codec: 'normal',
    bitRate: 'normal',
    similarity: 'normal',
  };
}

/** 초기 선택 상태는 항상 비워 둔다. */
export function createInitialSelection(): ReadonlySet<number> {
  return new Set<number>();
}

/** 영상 선택 상태를 반전한 새 집합을 반환한다. */
export function toggleVideoSelection(selectedIds: ReadonlySet<number>, videoId: number): Set<number> {
  const next = new Set(selectedIds);
  if (next.has(videoId)) next.delete(videoId);
  else next.add(videoId);
  return next;
}

/** 대표 영상은 남기고 대표가 아닌 영상만 선택한다. 대표가 없으면 첫 항목을 남겨 전체 선택을 막는다. */
export function selectNonRepresentatives(
  group: DuplicateGroup,
  selectedIds: ReadonlySet<number>,
): Set<number> {
  const next = new Set(selectedIds);
  if (group.members.length === 0) return next;

  const hasRepresentative = group.members.some((member) => member.isRepresentative);
  for (let i = 0; i < group.members.length; i++) {
    const member = group.members[i]!;
    const shouldKeep = hasRepresentative ? member.isRepresentative : i === 0;
    if (shouldKeep) next.delete(member.video.id);
    else next.add(member.video.id);
  }
  return next;
}

/** 현재 페이지의 모든 묶음에 대해 대표가 아닌 영상을 선택한다. */
export function selectPageNonRepresentatives(
  groups: readonly DuplicateGroup[],
  selectedIds: ReadonlySet<number>,
): Set<number> {
  let next = new Set(selectedIds);
  for (const group of groups) {
    next = selectNonRepresentatives(group, next);
  }
  return next;
}

/** 특정 묶음에 속한 영상의 선택만 해제한다. */
export function clearGroupSelection(
  group: DuplicateGroup,
  selectedIds: ReadonlySet<number>,
): Set<number> {
  const next = new Set(selectedIds);
  for (const member of group.members) {
    next.delete(member.video.id);
  }
  return next;
}

/** 현재 화면 묶음에 존재하지 않는 stale ID를 선택에서 제거한다. */
export function pruneSelection(
  groups: readonly DuplicateGroup[],
  selectedIds: ReadonlySet<number>,
): Set<number> {
  const validIds = new Set<number>();
  for (const group of groups) {
    for (const member of group.members) {
      validIds.add(member.video.id);
    }
  }
  const next = new Set<number>();
  for (const id of selectedIds) {
    if (validIds.has(id)) next.add(id);
  }
  return next;
}

/** 단일 묶음의 선택 상태와 휴지통 이동 가능 여부를 계산한다. */
export function validateGroupSelection(
  group: DuplicateGroup,
  selectedIds: ReadonlySet<number>,
): GroupSelectionState {
  const totalCount = group.members.length;
  let selectedCount = 0;
  let selectedBytes = 0;
  for (const member of group.members) {
    if (selectedIds.has(member.video.id)) {
      selectedCount++;
      selectedBytes += member.video.sizeBytes;
    }
  }
  const remainingCount = totalCount - selectedCount;
  const allSelected = totalCount > 0 && remainingCount === 0;
  const canTrash = selectedCount > 0 && !allSelected;
  const message = allSelected
    ? '묶음의 모든 영상을 휴지통으로 보낼 수 없습니다. 최소 1개 영상은 남겨 두세요.'
    : null;

  return {
    selectedCount,
    remainingCount,
    totalCount,
    selectedBytes,
    allSelected,
    canTrash,
    message,
  };
}

/** 대상 묶음들에서 선택된 영상으로 휴지통 이동 계획을 만들고 전체 선택을 차단한다. */
export function validateTrashPlan(
  groups: readonly DuplicateGroup[],
  selectedIds: ReadonlySet<number>,
): TrashPlan {
  const blockedGroupIds: number[] = [];
  const videos: VideoItem[] = [];
  const ids: number[] = [];
  const seenIds = new Set<number>();
  let totalBytes = 0;

  for (const group of groups) {
    if (group.members.length > 0 && group.members.every((member) => selectedIds.has(member.video.id))) {
      blockedGroupIds.push(group.id);
    }
    for (const member of group.members) {
      const id = member.video.id;
      if (!selectedIds.has(id) || seenIds.has(id)) continue;
      seenIds.add(id);
      videos.push(member.video);
      ids.push(id);
      totalBytes += member.video.sizeBytes;
    }
  }

  if (videos.length === 0) {
    return {
      ok: false,
      reason: 'empty',
      blockedGroupIds: [],
      videos: [],
      ids: [],
      totalBytes: 0,
      message: '휴지통으로 이동할 영상을 선택하세요.',
    };
  }

  if (blockedGroupIds.length > 0) {
    return {
      ok: false,
      reason: 'all-selected',
      blockedGroupIds,
      videos,
      ids,
      totalBytes,
      message: '묶음의 모든 영상을 휴지통으로 보낼 수 없습니다. 각 묶음마다 최소 1개 영상은 남겨 두세요.',
    };
  }

  return {
    ok: true,
    reason: 'ok',
    blockedGroupIds: [],
    videos,
    ids,
    totalBytes,
    message: null,
  };
}

/** TrashResult를 화면에 표시할 파일 이름, 경로, 용량, 실패 사유 요약으로 바꾼다. */
export function buildTrashOutcome(
  result: TrashResult,
  videoById: ReadonlyMap<number, VideoItem>,
): TrashOutcome {
  let trashedBytes = 0;
  const trashed: TrashedItemSummary[] = result.trashed.map((id) => {
    const video = videoById.get(id);
    const sizeBytes = video?.sizeBytes ?? 0;
    trashedBytes += sizeBytes;
    return {
      id,
      fileName: video?.fileName ?? `영상 #${id}`,
      path: video?.path ?? null,
      sizeBytes,
    };
  });

  const failed: FailedItemSummary[] = result.failed.map((item) => {
    const video = videoById.get(item.id);
    return {
      id: item.id,
      fileName: video?.fileName ?? `영상 #${item.id}`,
      path: video?.path ?? null,
      reason: item.reason,
    };
  });

  return {
    trashed,
    trashedCount: trashed.length,
    trashedBytes,
    failed,
    failedCount: failed.length,
  };
}

export function formatResolution(width: number | null, height: number | null): string {
  if (width === null || height === null || width <= 0 || height <= 0) return '-';
  return `${width} × ${height}`;
}

export function formatBitRate(bitRate: number | null): string {
  if (bitRate === null || !Number.isFinite(bitRate) || bitRate <= 0) return '-';
  if (bitRate >= 1_000_000) {
    const mbps = bitRate / 1_000_000;
    return `${mbps >= 100 ? Math.round(mbps) : mbps.toFixed(1)} Mbps`;
  }
  if (bitRate >= 1_000) return `${Math.round(bitRate / 1_000)} kbps`;
  return `${Math.round(bitRate)} bps`;
}

export function formatCodec(videoCodec: string | null, audioCodec: string | null): string {
  const video = videoCodec?.trim() || null;
  const audio = audioCodec?.trim() || null;
  if (video && audio) return `${video} / ${audio}`;
  if (video) return video;
  if (audio) return `- / ${audio}`;
  return '-';
}

export function formatSimilarity(similarity: number): string {
  const pct = clamp01(similarity) * 100;
  const rounded = Math.round(pct * 10) / 10;
  if (Math.abs(rounded - Math.round(rounded)) < 0.05) return `${Math.round(rounded)}%`;
  return `${rounded.toFixed(1)}%`;
}

/** 묶음 내 영상의 각 지표가 서로 다른지와 가장 좋은 값을 판정한다. */
export function analyzeGroupComparison(members: readonly DuplicateMember[]): GroupComparison {
  const byVideoId = new Map<number, MetricHighlights>();
  const diffMetrics = new Set<ComparisonMetric>();

  for (const member of members) {
    byVideoId.set(member.video.id, defaultHighlights());
  }
  if (members.length <= 1) {
    return { byVideoId, diffMetrics };
  }

  const markMetric = (
    metric: ComparisonMetric,
    labels: readonly string[],
    isBestAt: (index: number) => boolean,
    hasBest: boolean,
  ) => {
    const distinct = new Set(labels);
    if (distinct.size <= 1) return;
    diffMetrics.add(metric);
    for (let i = 0; i < members.length; i++) {
      const target = byVideoId.get(members[i]!.video.id);
      if (!target) continue;
      target[metric] = hasBest && isBestAt(i) ? 'best' : 'diff';
    }
  };

  // 해상도: 표시 문자열이 다르면 양수 면적 최댓값을 best로 표시한다.
  const resolutionLabels = members.map((m) => formatResolution(m.video.width, m.video.height));
  const areas = members.map((m) =>
    m.video.width !== null && m.video.height !== null && m.video.width > 0 && m.video.height > 0
      ? m.video.width * m.video.height
      : 0,
  );
  const maxArea = Math.max(0, ...areas);
  markMetric('resolution', resolutionLabels, (i) => maxArea > 0 && areas[i] === maxArea, maxArea > 0);

  // 용량: 화질과 절감 관점이 상충하므로 최고 배지 없이 차이만 강조한다.
  const sizeKeys = members.map((m) => String(m.video.sizeBytes));
  markMetric('sizeBytes', sizeKeys, () => false, false);

  // 길이: 표시 문자열이 다르면 반올림 초 최댓값을 best로 표시한다.
  const durationLabels = members.map((m) => formatDuration(m.video.durationSec));
  const roundedDurations = members.map((m) =>
    m.video.durationSec !== null && Number.isFinite(m.video.durationSec) && m.video.durationSec >= 0
      ? Math.round(m.video.durationSec)
      : null,
  );
  let maxDuration: number | null = null;
  for (const value of roundedDurations) {
    if (value !== null && (maxDuration === null || value > maxDuration)) maxDuration = value;
  }
  markMetric(
    'duration',
    durationLabels,
    (i) => maxDuration !== null && roundedDurations[i] === maxDuration,
    maxDuration !== null,
  );

  // 코덱: 대소문자 무시 비교 후 차이가 있으면 diff만 표시한다.
  const codecKeys = members.map((m) => formatCodec(m.video.videoCodec, m.video.audioCodec).toLowerCase());
  markMetric('codec', codecKeys, () => false, false);

  // 비트레이트: 표시 문자열이 다르면 양수 최댓값의 표시 문자열과 일치하는 항목을 best로 표시한다.
  const bitRateLabels = members.map((m) => formatBitRate(m.video.bitRate));
  let maxBitRate = 0;
  for (const member of members) {
    const value = member.video.bitRate;
    if (value !== null && Number.isFinite(value) && value > maxBitRate) maxBitRate = value;
  }
  const bestBitRateLabel = maxBitRate > 0 ? formatBitRate(maxBitRate) : null;
  markMetric(
    'bitRate',
    bitRateLabels,
    (i) => bestBitRateLabel !== null && bitRateLabels[i] === bestBitRateLabel,
    bestBitRateLabel !== null,
  );

  // 유사도: 표시 문자열이 다르면 클램프한 최댓값의 표시 문자열과 일치하는 항목을 best로 표시한다.
  const simLabels = members.map((m) => formatSimilarity(m.similarity));
  const maxSim = Math.max(...members.map((m) => clamp01(m.similarity)));
  const bestSimLabel = formatSimilarity(maxSim);
  markMetric('similarity', simLabels, (i) => simLabels[i] === bestSimLabel, true);

  return { byVideoId, diffMetrics };
}

export interface ViewStateParams {
  isPending: boolean;
  isError: boolean;
  activeDedupeJob: Job | null;
  latestDedupeJob: Job | null;
  groupsCount: number;
  /** 유형이나 그룹으로 거르고 있는지 */
  isFiltered: boolean;
  unfilteredTotal: number;
  hadGroupsInSession: boolean;
}

/** 현재 조회 및 작업 상태에 따라 표시할 화면 상태를 결정한다. */
export function resolveViewState(params: ViewStateParams): DuplicatesViewState {
  if (params.isPending) return 'loading';
  if (params.isError) return 'error';
  if (params.groupsCount > 0) return 'list';
  if (params.activeDedupeJob !== null) return 'running-empty';
  if (params.isFiltered && params.unfilteredTotal > 0) return 'empty-filter';
  if (params.latestDedupeJob?.status === 'done' || params.hadGroupsInSession) return 'empty';
  return 'before-check';
}

/** 총 묶음 수와 페이지 크기에 맞게 현재 페이지를 유효 범위로 보정한다. */
export function clampPage(
  page: number,
  total: number,
  pageSize: number,
): { page: number; totalPages: number; offset: number } {
  const safeSize = Math.max(1, Math.floor(pageSize));
  const safeTotal = Math.max(0, Math.floor(total));
  const totalPages = Math.max(1, Math.ceil(safeTotal / safeSize));
  const safePage = Math.min(totalPages, Math.max(1, Number.isFinite(page) ? Math.floor(page) : 1));
  return {
    page: safePage,
    totalPages,
    offset: (safePage - 1) * safeSize,
  };
}

/** 중복 목록의 묶음 수와 확보 가능 용량을 집계한다. */
export function summarizeDuplicates(
  groups: readonly DuplicateGroup[],
  total: number,
): { groupCount: number; reclaimableBytes: number; isPartial: boolean; sampledCount: number } {
  const safeTotal = Math.max(0, total);
  const reclaimableBytes = groups.reduce((sum, group) => sum + group.reclaimableBytes, 0);
  return {
    groupCount: safeTotal,
    reclaimableBytes,
    isPartial: safeTotal > groups.length,
    sampledCount: groups.length,
  };
}

/** 작업 스냅샷을 병합할 때 이미 더 앞선 상태(running, 종료 상태)를 오래된 응답으로 덮어쓰지 않는다. */
export function mergeJobSnapshot(prev: readonly Job[], incoming: Job): Job[] {
  const rank = (job: Job): number => {
    if (job.finishedAt !== null || job.status === 'done' || job.status === 'failed' || job.status === 'cancelled') {
      return 3;
    }
    if (job.status === 'running') return 2;
    return 1;
  };
  const index = prev.findIndex((item) => item.id === incoming.id);
  if (index === -1) return [incoming, ...prev];
  const existing = prev[index]!;
  if (rank(incoming) < rank(existing)) return [...prev];
  const next = [...prev];
  next[index] = incoming;
  return next;
}

/** 키보드 방향키 조작 시 스프라이트 탐색 비율(0~1)을 한 단계 이동한다. */
export function stepScrubRatio(current: number | null, direction: -1 | 1, spriteCount: number): number {
  if (current === null) return direction > 0 ? 0 : 1;
  const step = 1 / Math.max(1, spriteCount - 1);
  return clamp01(current + direction * step);
}
