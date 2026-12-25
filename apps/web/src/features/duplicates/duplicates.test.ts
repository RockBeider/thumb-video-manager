import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DeleteResult, DuplicateGroup, DuplicateMember, Job, VideoItem } from '@tvm/shared';
import {
  analyzeGroupComparison,
  buildDeleteOutcome,
  clampPage,
  clearGroupSelection,
  createInitialSelection,
  formatBitRate,
  formatCodec,
  formatResolution,
  formatSimilarity,
  mergeJobSnapshot,
  pruneSelection,
  resolveViewState,
  selectNonRepresentatives,
  selectPageNonRepresentatives,
  stepScrubRatio,
  summarizeDuplicates,
  toggleVideoSelection,
  validateGroupSelection,
  validateDeletePlan,
} from './logic.ts';

function makeVideo(id: number, overrides: Partial<VideoItem> = {}): VideoItem {
  return {
    id,
    folderId: 1,
    path: `C:/videos/sample-${id}.mp4`,
    fileName: `sample-${id}.mp4`,
    sizeBytes: 100 * 1024 * 1024,
    mtimeMs: 1700000000000,
    quickHash: null,
    durationSec: 120,
    width: 1920,
    height: 1080,
    fps: 30,
    videoCodec: 'h264',
    audioCodec: 'aac',
    bitRate: 5_000_000,
    status: 'ok',
    error: null,
    addedAt: 1700000000000,
    assets: null,
    ...overrides,
  };
}

function makeMember(
  id: number,
  options: { isRepresentative?: boolean; similarity?: number; video?: Partial<VideoItem> } = {},
): DuplicateMember {
  return {
    video: makeVideo(id, options.video),
    similarity: options.similarity ?? (options.isRepresentative ? 1 : 0.95),
    isRepresentative: options.isRepresentative ?? false,
  };
}

function makeGroup(
  id: number,
  members: DuplicateMember[],
  kind: DuplicateGroup['kind'] = 'exact',
): DuplicateGroup {
  const reclaimableBytes = members.reduce(
    (sum, member) => sum + (member.isRepresentative ? 0 : member.video.sizeBytes),
    0,
  );
  return { id, kind, members, reclaimableBytes };
}

function makeJob(status: Job['status']): Job {
  return {
    id: `job-${status}`,
    type: 'dedupe',
    label: '중복 검사',
    status,
    processed: 0,
    total: null,
    message: null,
    error: null,
    createdAt: 1,
    finishedAt: status === 'done' || status === 'failed' || status === 'cancelled' ? 2 : null,
  };
}

test('초기 선택 상태는 비어 있다', () => {
  const initial = createInitialSelection();
  assert.equal(initial.size, 0);
});

test('대표 외 모두 선택은 대표를 남기고 이미 선택된 대표도 해제한다', () => {
  const group = makeGroup(1, [
    makeMember(1, { isRepresentative: true }),
    makeMember(2),
    makeMember(3),
  ]);
  const all = new Set([1, 2, 3]);
  const selected = selectNonRepresentatives(group, all);
  assert.deepEqual([...selected].sort((a, b) => a - b), [2, 3]);

  const toggled = toggleVideoSelection(selected, 2);
  assert.deepEqual([...toggled].sort((a, b) => a - b), [3]);

  const cleared = clearGroupSelection(group, selected);
  assert.equal(cleared.size, 0);
});

test('대표 표시가 없는 비정상 묶음에서도 첫 항목을 남겨 전체 선택을 방지한다', () => {
  const group = makeGroup(1, [
    makeMember(10, { isRepresentative: false }),
    makeMember(11, { isRepresentative: false }),
    makeMember(12, { isRepresentative: false }),
  ]);
  const selected = selectNonRepresentatives(group, new Set([10, 11, 12]));
  assert.deepEqual([...selected].sort((a, b) => a - b), [11, 12]);
  assert.equal(validateGroupSelection(group, selected).canDelete, true);
});

test('단일 묶음(2개·5개 이상)에서 모든 영상을 고르면 진행을 차단한다', () => {
  const pair = makeGroup(1, [makeMember(1, { isRepresentative: true }), makeMember(2)]);
  assert.equal(validateGroupSelection(pair, new Set([2])).canDelete, true);
  assert.equal(validateDeletePlan([pair], new Set([2])).ok, true);

  const pairAll = validateGroupSelection(pair, new Set([1, 2]));
  assert.equal(pairAll.allSelected, true);
  assert.equal(pairAll.canDelete, false);
  assert.ok(pairAll.message);
  const pairPlan = validateDeletePlan([pair], new Set([1, 2]));
  assert.equal(pairPlan.ok, false);
  assert.equal(pairPlan.reason, 'all-selected');
  assert.deepEqual(pairPlan.blockedGroupIds, [1]);

  const five = makeGroup(2, [
    makeMember(10, { isRepresentative: true }),
    makeMember(11),
    makeMember(12),
    makeMember(13),
    makeMember(14),
  ]);
  const fourSelected = new Set([11, 12, 13, 14]);
  assert.equal(validateDeletePlan([five], fourSelected).ok, true);

  const fiveAll = validateDeletePlan([five], new Set([10, 11, 12, 13, 14]));
  assert.equal(fiveAll.ok, false);
  assert.equal(fiveAll.reason, 'all-selected');
  assert.deepEqual(fiveAll.blockedGroupIds, [2]);
});

test('다중 묶음 중 한 묶음만 전체 선택돼도 전체 정리 계획을 차단하고 stale ID를 제외한다', () => {
  const g1 = makeGroup(1, [makeMember(1, { isRepresentative: true }), makeMember(2)]);
  const g2 = makeGroup(2, [makeMember(3, { isRepresentative: true }), makeMember(4)]);

  const emptyPlan = validateDeletePlan([g1, g2], new Set([999]));
  assert.equal(emptyPlan.ok, false);
  assert.equal(emptyPlan.reason, 'empty');

  const blocked = validateDeletePlan([g1, g2], new Set([2, 3, 4, 999]));
  assert.equal(blocked.ok, false);
  assert.equal(blocked.reason, 'all-selected');
  assert.deepEqual(blocked.blockedGroupIds, [2]);
  assert.deepEqual(blocked.ids, [2, 3, 4]);

  const pageSelected = selectPageNonRepresentatives([g1, g2], new Set([999]));
  const pruned = pruneSelection([g1, g2], pageSelected);
  assert.deepEqual([...pruned].sort((a, b) => a - b), [2, 4]);

  const valid = validateDeletePlan([g1, g2], new Set([2, 4, 999]));
  assert.equal(valid.ok, true);
  assert.deepEqual(valid.ids, [2, 4]);
  assert.equal(valid.totalBytes, 200 * 1024 * 1024);
});

test('DeleteResult의 성공과 실패를 파일 이름, 경로, 용량, 사유로 매핑한다', () => {
  const v1 = makeVideo(1, { fileName: 'dup-a.mp4', sizeBytes: 1024 });
  const v2 = makeVideo(2, { fileName: 'dup-b.mp4', path: 'C:/videos/locked/dup-b.mp4', sizeBytes: 2048 });
  const map = new Map<number, VideoItem>([
    [1, v1],
    [2, v2],
  ]);
  const result: DeleteResult = {
    deleted: [1],
    failed: [
      { id: 2, reason: '다른 프로그램에서 사용 중입니다.' },
      { id: 99, reason: '영상을 찾을 수 없습니다.' },
    ],
  };
  const outcome = buildDeleteOutcome(result, map, []);
  assert.equal(outcome.deletedCount, 1);
  assert.equal(outcome.deletedBytes, 1024);
  assert.equal(outcome.deleted[0]?.fileName, 'dup-a.mp4');
  assert.equal(outcome.failedCount, 2);
  assert.deepEqual(outcome.failed[0], {
    id: 2,
    fileName: 'dup-b.mp4',
    path: 'C:/videos/locked/dup-b.mp4',
    reason: '다른 프로그램에서 사용 중입니다.',
  });
  assert.deepEqual(outcome.failed[1], {
    id: 99,
    fileName: '영상 #99',
    path: null,
    reason: '영상을 찾을 수 없습니다.',
  });
});

test('대표를 지우고 둘 이상 남은 유사 묶음만 다시 검사하도록 안내한다', () => {
  const members = () => [makeMember(1, { isRepresentative: true }), makeMember(2), makeMember(3)];
  const needsRecheck = (deleted: number[], kind: DuplicateGroup['kind']) =>
    buildDeleteOutcome({ deleted, failed: [] }, new Map(), [makeGroup(1, members(), kind)]).needsRecheck;
  assert.equal(needsRecheck([1], 'similar'), true);
  assert.equal(needsRecheck([2], 'similar'), false);
  assert.equal(needsRecheck([1, 2], 'similar'), false);
  assert.equal(needsRecheck([1], 'exact'), false);
});

test('이름이 같은 영상은 경로가 달라도 각각 선택하고 해제한다', () => {
  const groups = [
    makeGroup(1, [
      makeMember(1, { isRepresentative: true, video: { fileName: 'same.mp4', path: 'C:/a/same.mp4' } }),
      makeMember(2, { video: { fileName: 'same.mp4', path: 'Y:/b/same.mp4' } }),
    ]),
    makeGroup(2, [makeMember(3, { isRepresentative: true }), makeMember(4)]),
  ];
  const selected = toggleVideoSelection(createInitialSelection(), 2);
  assert.deepEqual(validateDeletePlan(groups, selected).videos.map((video) => video.path), ['Y:/b/same.mp4']);
  assert.equal(validateDeletePlan(groups, toggleVideoSelection(selected, 2)).reason, 'empty');
  assert.equal(validateDeletePlan([], selected).reason, 'empty');
});

test('비교 하이라이트는 완전 일치 시 normal, 유사 영상은 best/diff와 동점·null을 구분한다', () => {
  const exact = [
    makeMember(1, { isRepresentative: true, similarity: 1 }),
    makeMember(2, { isRepresentative: false, similarity: 1 }),
  ];
  const exactCmp = analyzeGroupComparison(exact);
  assert.equal(exactCmp.diffMetrics.size, 0);
  assert.deepEqual(exactCmp.byVideoId.get(1), {
    resolution: 'normal',
    sizeBytes: 'normal',
    duration: 'normal',
    codec: 'normal',
    bitRate: 'normal',
    similarity: 'normal',
  });

  const similar = [
    makeMember(10, {
      isRepresentative: true,
      similarity: 1,
      video: { width: 1920, height: 1080, sizeBytes: 500, durationSec: 120, videoCodec: 'h264', audioCodec: 'aac', bitRate: 6_000_000 },
    }),
    makeMember(11, {
      isRepresentative: false,
      similarity: 0.94,
      video: { width: 1920, height: 1080, sizeBytes: 300, durationSec: 110, videoCodec: 'hevc', audioCodec: 'aac', bitRate: 6_000_000 },
    }),
    makeMember(12, {
      isRepresentative: false,
      similarity: 0.91,
      video: { width: null, height: null, sizeBytes: 200, durationSec: null, videoCodec: null, audioCodec: null, bitRate: null },
    }),
  ];
  const cmp = analyzeGroupComparison(similar);
  assert.equal(cmp.diffMetrics.size, 6);
  assert.equal(cmp.byVideoId.get(10)?.resolution, 'best');
  assert.equal(cmp.byVideoId.get(11)?.resolution, 'best');
  assert.equal(cmp.byVideoId.get(12)?.resolution, 'diff');
  assert.equal(cmp.byVideoId.get(10)?.sizeBytes, 'diff');
  assert.equal(cmp.byVideoId.get(11)?.sizeBytes, 'diff');
  assert.equal(cmp.byVideoId.get(10)?.duration, 'best');
  assert.equal(cmp.byVideoId.get(11)?.duration, 'diff');
  assert.equal(cmp.byVideoId.get(12)?.duration, 'diff');
  assert.equal(cmp.byVideoId.get(10)?.codec, 'diff');
  assert.equal(cmp.byVideoId.get(10)?.bitRate, 'best');
  assert.equal(cmp.byVideoId.get(11)?.bitRate, 'best');
  assert.equal(cmp.byVideoId.get(12)?.bitRate, 'diff');
  assert.equal(cmp.byVideoId.get(10)?.similarity, 'best');
  assert.equal(cmp.byVideoId.get(11)?.similarity, 'diff');
});

test('화면 상태 분기를 우선순위에 맞게 판정한다', () => {
  const base = {
    isPending: false,
    isError: false,
    activeDedupeJob: null,
    latestDedupeJob: null,
    groupsCount: 0,
    isFiltered: false,
    unfilteredTotal: 0,
    hadGroupsInSession: false,
  };
  assert.equal(resolveViewState({ ...base, isPending: true }), 'loading');
  assert.equal(resolveViewState({ ...base, isError: true }), 'error');
  assert.equal(resolveViewState({ ...base, groupsCount: 2, activeDedupeJob: makeJob('running') }), 'list');
  assert.equal(resolveViewState({ ...base, activeDedupeJob: makeJob('running') }), 'running-empty');
  assert.equal(resolveViewState({ ...base, isFiltered: true, unfilteredTotal: 3 }), 'empty-filter');
  assert.equal(resolveViewState({ ...base, latestDedupeJob: makeJob('done') }), 'empty');
  assert.equal(resolveViewState({ ...base, hadGroupsInSession: true }), 'empty');
  assert.equal(resolveViewState(base), 'before-check');
});

test('페이지 보정, 요약, 포맷, 키보드 스크럽 계산', () => {
  assert.deepEqual(clampPage(5, 12, 10), { page: 2, totalPages: 2, offset: 10 });
  assert.deepEqual(clampPage(0, 0, 10), { page: 1, totalPages: 1, offset: 0 });

  const g1 = makeGroup(1, [makeMember(1, { isRepresentative: true }), makeMember(2, { video: { sizeBytes: 100 } })]);
  const g2 = makeGroup(2, [makeMember(3, { isRepresentative: true }), makeMember(4, { video: { sizeBytes: 250 } })]);
  assert.deepEqual(summarizeDuplicates([g1, g2], 2), {
    groupCount: 2,
    reclaimableBytes: 350,
    isPartial: false,
    sampledCount: 2,
  });
  assert.deepEqual(summarizeDuplicates([g1], 3), {
    groupCount: 3,
    reclaimableBytes: 100,
    isPartial: true,
    sampledCount: 1,
  });

  assert.equal(formatResolution(1920, 1080), '1920 × 1080');
  assert.equal(formatResolution(null, 1080), '-');
  assert.equal(formatBitRate(5_400_000), '5.4 Mbps');
  assert.equal(formatBitRate(128_000), '128 kbps');
  assert.equal(formatBitRate(500), '500 bps');
  assert.equal(formatBitRate(null), '-');
  assert.equal(formatCodec('h264', 'aac'), 'h264 / aac');
  assert.equal(formatCodec('hevc', null), 'hevc');
  assert.equal(formatCodec(null, 'opus'), '- / opus');
  assert.equal(formatCodec(null, null), '-');
  assert.equal(formatSimilarity(1), '100%');
  assert.equal(formatSimilarity(0.942), '94.2%');
  assert.equal(formatSimilarity(1.5), '100%');

  assert.equal(stepScrubRatio(null, 1, 5), 0);
  assert.equal(stepScrubRatio(null, -1, 5), 1);
  assert.equal(stepScrubRatio(0, 1, 5), 0.25);
  assert.equal(stepScrubRatio(0.9, 1, 5), 1);
  assert.equal(stepScrubRatio(0.1, -1, 5), 0);
});

test('작업 스냅샷 병합 시 이미 완료되거나 실행 중인 작업을 오래된 queued 응답으로 덮어쓰지 않는다', () => {
  const queued = makeJob('queued');
  const running = makeJob('running');
  const done = makeJob('done');

  const added = mergeJobSnapshot([], queued);
  assert.equal(added.length, 1);
  assert.equal(added[0]?.status, 'queued');

  const progressed = mergeJobSnapshot(added, running);
  assert.equal(progressed[0]?.status, 'running');

  const staleAfterRunning = mergeJobSnapshot(progressed, queued);
  assert.equal(staleAfterRunning[0]?.status, 'running');

  const finished = mergeJobSnapshot(progressed, done);
  assert.equal(finished[0]?.status, 'done');

  const staleAfterDone = mergeJobSnapshot(finished, queued);
  assert.equal(staleAfterDone[0]?.status, 'done');

  const staleRunningAfterDone = mergeJobSnapshot(finished, running);
  assert.equal(staleRunningAfterDone[0]?.status, 'done');
});
