import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { DuplicateGroup, GroupFilter, Job, VideoItem } from '@tvm/shared';
import { api } from '../../api/client.ts';
import { queryKeys } from '../../api/queries.ts';
import { formatBytes } from '../../components/format.ts';
import { GroupSelect } from '../../components/GroupSelect.tsx';
import { DuplicateGroupCard } from './DuplicateGroupCard.tsx';
import './duplicates.css';
import {
  buildTrashOutcome,
  clampPage,
  clearGroupSelection,
  createInitialSelection,
  mergeJobSnapshot,
  pruneSelection,
  resolveViewState,
  selectNonRepresentatives,
  selectPageNonRepresentatives,
  summarizeDuplicates,
  toggleVideoSelection,
  validateTrashPlan,
  type DuplicateFilter,
  type TrashOutcome,
  type ValidTrashPlan,
} from './logic.ts';
import { TrashConfirmDialog } from './TrashConfirmDialog.tsx';

const PAGE_SIZE = 10;
const SUMMARY_LIMIT = 500;

const FILTERS: readonly { value: DuplicateFilter; label: string }[] = [
  { value: 'all', label: '전체' },
  { value: 'exact', label: '완전 일치' },
  { value: 'similar', label: '유사 영상' },
];

function formatJobProgress(job: Job): string {
  if (job.total !== null) return `${job.processed.toLocaleString()} / ${job.total.toLocaleString()}`;
  if (job.message) return job.message;
  return job.status === 'queued' ? '대기 중' : '진행 중';
}

export function DuplicatesPage() {
  const client = useQueryClient();
  const [kindFilter, setKindFilter] = useState<DuplicateFilter>('all');
  const [groupFilter, setGroupFilter] = useState<GroupFilter | null>(null);
  const isFiltered = kindFilter !== 'all' || groupFilter !== null;
  const filterQuery = {
    ...(kindFilter !== 'all' && { kind: kindFilter }),
    ...(groupFilter !== null && { groupId: groupFilter }),
  };
  const [page, setPage] = useState(1);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<number>>(() => createInitialSelection());
  const [hadGroupsInSession, setHadGroupsInSession] = useState(false);
  const [pendingPlan, setPendingPlan] = useState<ValidTrashPlan | null>(null);
  const [trashOutcome, setTrashOutcome] = useState<TrashOutcome | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const jobsQuery = useQuery({ queryKey: queryKeys.jobs, queryFn: api.jobs });
  const jobs = jobsQuery.data ?? [];
  const activeDedupeJob =
    jobs.find((job) => job.type === 'dedupe' && (job.status === 'running' || job.status === 'queued')) ?? null;
  const latestDedupeJob = jobs.find((job) => job.type === 'dedupe') ?? null;

  const offset = (page - 1) * PAGE_SIZE;
  const pageQuery = useQuery({
    queryKey: [...queryKeys.duplicates, 'page', filterQuery, offset, PAGE_SIZE],
    queryFn: () => api.duplicates({ ...filterQuery, offset, limit: PAGE_SIZE }),
  });

  const total = pageQuery.data?.total ?? 0;
  const groups = useMemo(() => pageQuery.data?.groups ?? [], [pageQuery.data]);

  const summaryQuery = useQuery({
    queryKey: [...queryKeys.duplicates, 'summary', filterQuery],
    queryFn: () => api.duplicates({ ...filterQuery, offset: 0, limit: SUMMARY_LIMIT }),
    enabled: total > PAGE_SIZE,
  });

  const probeQuery = useQuery({
    queryKey: [...queryKeys.duplicates, 'probe'],
    queryFn: () => api.duplicates({ offset: 0, limit: 1 }),
    enabled: isFiltered && pageQuery.isSuccess && total === 0,
  });

  const unfilteredTotal = isFiltered ? (probeQuery.data?.total ?? 0) : total;

  useEffect(() => {
    if (total > 0 || unfilteredTotal > 0) setHadGroupsInSession(true);
  }, [total, unfilteredTotal]);

  const pageInfo = useMemo(() => clampPage(page, total, PAGE_SIZE), [page, total]);

  useEffect(() => {
    if (pageQuery.isSuccess && page !== pageInfo.page) {
      setPage(pageInfo.page);
    }
  }, [pageQuery.isSuccess, page, pageInfo.page]);

  useEffect(() => {
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      const pruned = pruneSelection(groups, prev);
      return pruned.size === prev.size ? prev : pruned;
    });
  }, [groups]);

  const summaryGroups = total > PAGE_SIZE ? (summaryQuery.data?.groups ?? groups) : groups;
  const summary = useMemo(() => summarizeDuplicates(summaryGroups, total), [summaryGroups, total]);
  const summaryLoading = total > PAGE_SIZE && summaryQuery.isPending;

  const pagePlan = useMemo(() => validateTrashPlan(groups, selectedIds), [groups, selectedIds]);
  const hasSelection = pagePlan.ids.length > 0;

  const viewState = resolveViewState({
    isPending: pageQuery.isPending || (groups.length === 0 && pageQuery.isFetching && activeDedupeJob === null),
    isError: pageQuery.isError,
    activeDedupeJob,
    latestDedupeJob,
    groupsCount: groups.length,
    isFiltered,
    unfilteredTotal,
    hadGroupsInSession,
  });

  const startDedupe = useMutation({
    mutationFn: api.dedupe,
    onMutate: () => {
      setActionError(null);
      setNotice(null);
    },
    onSuccess: (job) => {
      client.setQueryData<Job[]>(queryKeys.jobs, (prev = []) => mergeJobSnapshot(prev, job));
      void client.invalidateQueries({ queryKey: queryKeys.jobs });
    },
    onError: (error: Error) => setActionError(error.message),
  });

  const cancelDedupe = useMutation({
    mutationFn: api.cancelJob,
    onError: (error: Error) => setActionError(error.message),
  });

  const ignoreMutation = useMutation({
    mutationFn: api.ignoreDuplicate,
    onMutate: () => {
      setActionError(null);
      setNotice(null);
    },
    onSuccess: async (_, groupId) => {
      const target = groups.find((group) => group.id === groupId);
      if (target) setSelectedIds((prev) => clearGroupSelection(target, prev));
      setNotice('선택한 묶음을 중복이 아닌 것으로 표시했습니다.');
      await client.invalidateQueries({ queryKey: queryKeys.duplicates });
    },
    onError: (error: Error) => setActionError(error.message),
  });

  const trashMutation = useMutation({
    mutationFn: (plan: ValidTrashPlan) => api.trashVideos(plan.ids),
    onMutate: () => {
      setActionError(null);
      setNotice(null);
    },
    onSuccess: async (result, plan) => {
      const videoById = new Map<number, VideoItem>(plan.videos.map((video) => [video.id, video]));
      const outcome = buildTrashOutcome(result, videoById);
      setTrashOutcome(outcome);
      setPendingPlan(null);
      setSelectedIds((prev) => {
        const next = new Set(prev);
        for (const id of result.trashed) next.delete(id);
        return next;
      });
      await Promise.all(
        [queryKeys.duplicates, queryKeys.videos, queryKeys.folders, queryKeys.folderTree, queryKeys.groups, queryKeys.people, queryKeys.status].map((queryKey) =>
          client.invalidateQueries({ queryKey }),
        ),
      );
    },
    onError: (error: Error) => {
      setPendingPlan(null);
      setActionError(error.message);
    },
  });

  const openMutation = useMutation({
    mutationFn: api.openVideo,
    onMutate: () => setActionError(null),
    onError: (error: Error) => setActionError(error.message),
  });

  const revealMutation = useMutation({
    mutationFn: api.revealVideo,
    onMutate: () => setActionError(null),
    onError: (error: Error) => setActionError(error.message),
  });

  const busy =
    activeDedupeJob !== null ||
    startDedupe.isPending ||
    cancelDedupe.isPending ||
    trashMutation.isPending ||
    ignoreMutation.isPending;

  const changeFilter = (kind: DuplicateFilter, group: GroupFilter | null) => {
    if (kind === kindFilter && group === groupFilter) return;
    setKindFilter(kind);
    setGroupFilter(group);
    setPage(1);
    setSelectedIds(createInitialSelection());
  };

  const handlePageChange = (nextPage: number) => {
    setPage(nextPage);
    setSelectedIds(createInitialSelection());
  };

  const handleToggleVideo = (videoId: number) => {
    setSelectedIds((prev) => toggleVideoSelection(prev, videoId));
  };

  const handleSelectNonReps = (group: DuplicateGroup) => {
    setSelectedIds((prev) => selectNonRepresentatives(group, prev));
  };

  const handleClearGroup = (group: DuplicateGroup) => {
    setSelectedIds((prev) => clearGroupSelection(group, prev));
  };

  const handleIgnoreGroup = (groupId: number) => {
    if (busy) return;
    ignoreMutation.mutate(groupId);
  };

  const handleRequestTrash = (plan: ValidTrashPlan) => {
    if (busy) return;
    setActionError(null);
    setPendingPlan(plan);
  };

  const handleRequestPageTrash = () => {
    if (busy || !pagePlan.ok) return;
    setActionError(null);
    setPendingPlan(pagePlan);
  };

  return (
    <div className="duplicates">
      <header className="dup-header">
        <div className="dup-header-main">
          <h1>중복 영상</h1>
          <p className="dup-muted">완전히 같은 파일과 장면이 비슷한 영상을 나란히 비교해 정리합니다.</p>
        </div>
        <div className="dup-header-actions">
          <div className="dup-stats" aria-label="중복 검사 요약">
            <div className="dup-stat">
              <span>{isFiltered ? '필터 묶음' : '전체 묶음'}</span>
              <strong>{pageQuery.isSuccess ? `${summary.groupCount.toLocaleString()}개` : '-'}</strong>
            </div>
            <div className="dup-stat">
              <span>확보할 수 있는 용량</span>
              <strong>
                {!pageQuery.isSuccess
                  ? '-'
                  : summaryLoading
                    ? '계산 중...'
                    : `${formatBytes(summary.reclaimableBytes)}${summary.isPartial ? ' 이상' : ''}`}
              </strong>
              {summary.isPartial && !summaryLoading && (
                <small>상위 {summary.sampledCount.toLocaleString()}묶음 기준</small>
              )}
            </div>
          </div>
          <button
            type="button"
            className="dup-btn-primary"
            disabled={activeDedupeJob !== null || startDedupe.isPending}
            onClick={() => startDedupe.mutate()}
          >
            {activeDedupeJob ? '중복 검사 중...' : '중복 검사 시작'}
          </button>
        </div>
      </header>

      {activeDedupeJob && viewState !== 'running-empty' && (
        <div className="dup-banner" role="status">
          <div className="dup-banner-info">
            <strong>중복 검사가 진행 중입니다 ({formatJobProgress(activeDedupeJob)})</strong>
            <span className="dup-muted">
              {activeDedupeJob.message ?? '검사가 끝날 때까지 정리와 제외 동작을 잠시 비활성화합니다.'}
            </span>
          </div>
          <progress
            {...(activeDedupeJob.total !== null && {
              value: activeDedupeJob.processed,
              max: Math.max(1, activeDedupeJob.total),
            })}
          />
          <button
            type="button"
            disabled={cancelDedupe.isPending}
            onClick={() => cancelDedupe.mutate(activeDedupeJob.id)}
          >
            취소
          </button>
        </div>
      )}

      {latestDedupeJob?.status === 'failed' && activeDedupeJob === null && (
        <div className="dup-banner dup-banner-error" role="alert">
          <div className="dup-banner-info">
            <strong>최근 중복 검사가 실패했습니다</strong>
            <span>{latestDedupeJob.error ?? '오류 원인을 확인한 뒤 다시 검사해 주세요.'}</span>
          </div>
        </div>
      )}

      {actionError && (
        <div className="dup-banner dup-banner-error" role="alert">
          <div className="dup-banner-info">{actionError}</div>
          <button type="button" onClick={() => setActionError(null)}>
            닫기
          </button>
        </div>
      )}

      {notice && (
        <div className="dup-banner dup-banner-status" role="status">
          <div className="dup-banner-info">{notice}</div>
          <button type="button" onClick={() => setNotice(null)}>
            닫기
          </button>
        </div>
      )}

      {trashOutcome && (
        <div
          className={`dup-banner${trashOutcome.failedCount > 0 ? ' dup-banner-error' : ' dup-banner-status'}`}
          role={trashOutcome.failedCount > 0 ? 'alert' : 'status'}
        >
          <div className="dup-banner-info">
            <strong>
              {trashOutcome.trashedCount > 0
                ? `${trashOutcome.trashedCount.toLocaleString()}개 영상(${formatBytes(trashOutcome.trashedBytes)})을 휴지통으로 이동했습니다.`
                : '휴지통으로 이동된 영상이 없습니다.'}
              {trashOutcome.failedCount > 0 && ` (${trashOutcome.failedCount.toLocaleString()}개 실패)`}
            </strong>
            {trashOutcome.failedCount > 0 && (
              <ul className="dup-failed-list">
                {trashOutcome.failed.map((item) => (
                  <li key={`${item.id}-${item.reason}`}>
                    <strong>{item.fileName}</strong>: {item.reason}
                    {item.path && <span> ({item.path})</span>}
                  </li>
                ))}
              </ul>
            )}
          </div>
          <button type="button" onClick={() => setTrashOutcome(null)}>
            닫기
          </button>
        </div>
      )}

      <div className="dup-toolbar">
        <div className="dup-filters" role="group" aria-label="중복 유형 필터">
          {FILTERS.map((item) => (
            <button
              key={item.value}
              type="button"
              aria-pressed={kindFilter === item.value}
              onClick={() => changeFilter(item.value, groupFilter)}
            >
              {item.label}
            </button>
          ))}
          <GroupSelect value={groupFilter} onChange={(group) => changeFilter(kindFilter, group)} />
        </div>
        <div className="dup-legend" aria-label="비교 표시 안내">
          <span>
            <span className="dup-pill dup-pill-best">최고</span> 묶음 내 가장 좋은 값
          </span>
          <span>
            <span className="dup-pill dup-pill-diff">다름</span> 서로 다른 값
          </span>
          <span>스프라이트 위에 마우스나 방향키를 움직이면 같은 비율의 장면을 함께 비교합니다.</span>
        </div>
      </div>

      {groupFilter !== null && viewState === 'list' && (
        <p className="dup-muted">
          고른 그룹의 영상이 하나라도 있는 묶음입니다. <span className="dup-pill dup-pill-outside">그룹 밖</span> 표시가 있는 영상은 비교를 위해 함께
          보여주며, 모두 선택할 때 함께 선택됩니다.
        </p>
      )}

      {viewState === 'loading' && (
        <section className="dup-state" role="status">
          <h2>중복 목록을 불러오는 중입니다</h2>
          <p className="dup-muted">잠시만 기다려 주세요.</p>
        </section>
      )}

      {viewState === 'error' && (
        <section className="dup-state" role="alert">
          <h2>중복 목록을 불러오지 못했습니다</h2>
          <p className="dup-muted">{pageQuery.error instanceof Error ? pageQuery.error.message : '요청에 실패했습니다.'}</p>
          <button type="button" onClick={() => void pageQuery.refetch()}>
            다시 시도
          </button>
        </section>
      )}

      {viewState === 'running-empty' && activeDedupeJob && (
        <section className="dup-state" role="status">
          <h2>중복 영상을 검사하고 있습니다</h2>
          <p className="dup-muted">{activeDedupeJob.message ?? '완전 일치 파일과 유사한 장면을 비교하는 중입니다.'}</p>
          <progress
            {...(activeDedupeJob.total !== null && {
              value: activeDedupeJob.processed,
              max: Math.max(1, activeDedupeJob.total),
            })}
          />
          <p>{formatJobProgress(activeDedupeJob)}</p>
          <button
            type="button"
            disabled={cancelDedupe.isPending}
            onClick={() => cancelDedupe.mutate(activeDedupeJob.id)}
          >
            취소
          </button>
        </section>
      )}

      {viewState === 'before-check' && (
        <section className="dup-state">
          <h2>아직 중복 검사를 실행하지 않았습니다</h2>
          <p className="dup-muted">
            중복 검사 시작 버튼을 누르면 완전히 같은 파일과 장면이 비슷한 영상을 찾아 묶어 보여줍니다.
          </p>
          <button
            type="button"
            className="dup-btn-primary"
            disabled={startDedupe.isPending}
            onClick={() => startDedupe.mutate()}
          >
            중복 검사 시작
          </button>
        </section>
      )}

      {viewState === 'empty-filter' && (
        <section className="dup-state">
          <h2>조건에 맞는 중복 묶음이 없습니다</h2>
          <p className="dup-muted">다른 필터를 선택하거나 전체 보기에서 중복 묶음을 확인하세요.</p>
          <button type="button" onClick={() => changeFilter('all', null)}>
            전체 보기
          </button>
        </section>
      )}

      {viewState === 'empty' && (
        <section className="dup-state">
          <h2>발견된 중복 영상이 없습니다</h2>
          <p className="dup-muted">새 영상을 추가하거나 스캔한 뒤 다시 검사할 수 있습니다.</p>
          <button
            type="button"
            className="dup-btn-primary"
            disabled={startDedupe.isPending}
            onClick={() => startDedupe.mutate()}
          >
            다시 검사
          </button>
        </section>
      )}

      {viewState === 'list' && (
        <>
          <div className="dup-bulkbar">
            <div>
              {hasSelection ? (
                <span>
                  현재 페이지에서 <strong>{pagePlan.ids.length.toLocaleString()}개</strong> 선택 (
                  <strong>{formatBytes(pagePlan.totalBytes)}</strong>)
                </span>
              ) : (
                <span className="dup-muted">
                  휴지통으로 이동할 영상을 직접 고르거나 대표 외 모두 선택 버튼을 누르세요.
                </span>
              )}
            </div>
            <div className="dup-bulk-actions">
              <button
                type="button"
                disabled={busy}
                onClick={() => setSelectedIds((prev) => selectPageNonRepresentatives(groups, prev))}
              >
                현재 페이지 대표 외 모두 선택
              </button>
              <button
                type="button"
                disabled={busy || !hasSelection}
                onClick={() => setSelectedIds(createInitialSelection())}
              >
                선택 모두 해제
              </button>
              <button
                type="button"
                className="dup-btn-danger"
                disabled={busy || !pagePlan.ok}
                onClick={handleRequestPageTrash}
              >
                {hasSelection
                  ? `선택한 ${pagePlan.ids.length.toLocaleString()}개 휴지통으로 이동`
                  : '휴지통으로 이동'}
              </button>
            </div>
          </div>

          {pagePlan.reason === 'all-selected' && (
            <p className="dup-alert" role="alert">
              {pagePlan.message}
            </p>
          )}

          <div className="dup-groups">
            {groups.map((group) => (
              <DuplicateGroupCard
                key={group.id}
                group={group}
                selectedIds={selectedIds}
                busy={busy}
                onToggleVideo={handleToggleVideo}
                onSelectNonReps={handleSelectNonReps}
                onClearGroup={handleClearGroup}
                onRequestTrash={handleRequestTrash}
                onIgnoreGroup={handleIgnoreGroup}
                onOpenVideo={(id) => openMutation.mutate(id)}
                onRevealVideo={(id) => revealMutation.mutate(id)}
              />
            ))}
          </div>

          {pageInfo.totalPages > 1 && (
            <nav className="dup-pagination" aria-label="중복 묶음 페이지 이동">
              <button
                type="button"
                disabled={pageInfo.page <= 1}
                onClick={() => handlePageChange(pageInfo.page - 1)}
              >
                이전 페이지
              </button>
              <span>
                {pageInfo.page.toLocaleString()} / {pageInfo.totalPages.toLocaleString()} 페이지 (총{' '}
                {total.toLocaleString()}묶음)
              </span>
              <button
                type="button"
                disabled={pageInfo.page >= pageInfo.totalPages}
                onClick={() => handlePageChange(pageInfo.page + 1)}
              >
                다음 페이지
              </button>
            </nav>
          )}
        </>
      )}

      <TrashConfirmDialog
        plan={pendingPlan}
        isPending={trashMutation.isPending}
        onCancel={() => {
          if (!trashMutation.isPending) setPendingPlan(null);
        }}
        onConfirm={() => {
          if (pendingPlan && !trashMutation.isPending) trashMutation.mutate(pendingPlan);
        }}
      />
    </div>
  );
}
