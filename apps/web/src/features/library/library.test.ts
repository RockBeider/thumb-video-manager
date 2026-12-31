import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Job } from '@tvm/shared';
import { appearanceLabel, toAppearances } from './appearances.ts';
import { summarizeJobs } from './jobs.ts';
import { formatSceneTime, gridLayout, moveIndex, nearestTile, pagesForRows, parseThumbSize, readableError } from './layout.ts';
import { applyFilters, DEFAULT_FILTERS, isFiltered, panelFilters, parseFilters, parseId, SORT_OPTIONS, toListQuery, withVideo } from './query.ts';

test('조건을 주소에 쓰고 다시 읽는다', () => {
  const filters = { search: '여행 100%', folderId: 3, groupId: 'none', personId: 5, status: 'error', sort: 'fileName', order: 'asc' } as const;
  const params = applyFilters(new URLSearchParams('video=7'), filters);
  assert.deepEqual(parseFilters(new URLSearchParams(params.toString())), filters);
  assert.equal(params.get('video'), '7');
  assert.deepEqual(toListQuery(filters), filters);
});

test('기본값은 주소와 요청에서 생략한다', () => {
  const params = applyFilters(new URLSearchParams('search=a&folderId=3&groupId=2&personId=4&status=ok&order=asc&video=7'), DEFAULT_FILTERS);
  assert.equal(params.toString(), 'video=7');
  assert.equal(withVideo(params, null).toString(), '');
  assert.deepEqual(toListQuery(DEFAULT_FILTERS), { sort: 'addedAt', order: 'desc' });
});

test('한 조건만 바꾸면 나머지는 유지한다', () => {
  assert.equal(applyFilters(new URLSearchParams('search=a&status=ok'), { status: 'missing' }).toString(), 'search=a&status=missing');
});

test('잘못된 주소 값은 무시한다', () => {
  assert.deepEqual(parseFilters(new URLSearchParams('search=%20&folderId=-1&groupId=all&personId=x&status=x&sort=path&order=up')), DEFAULT_FILTERS);
  assert.deepEqual(['1', '0', '1.5', '1e3', '', '99999999999999999999', null].map(parseId), [1, null, null, null, null, null, null]);
});

test('정렬만 바꾼 상태는 검색 조건으로 보지 않는다', () => {
  assert.equal(isFiltered({ ...DEFAULT_FILTERS, sort: 'fileName', order: 'asc' }), false);
  assert.equal(isFiltered({ ...DEFAULT_FILTERS, status: 'missing' }), true);
  assert.equal(isFiltered({ ...DEFAULT_FILTERS, groupId: 1 }), true);
  assert.equal(isFiltered({ ...DEFAULT_FILTERS, personId: 1 }), true);
  assert.equal(isFiltered({ ...DEFAULT_FILTERS, search: 'a' }), true);
});

test('필터 칸에서 고른 조건만 센다', () => {
  assert.deepEqual(panelFilters({ ...DEFAULT_FILTERS, search: 'a', sort: 'fileName' }), []);
  assert.deepEqual(panelFilters({ ...DEFAULT_FILTERS, status: 'ok', groupId: 'none', folderId: 3 }), ['folderId', 'groupId', 'status']);
});

test('정렬 선택란에 모든 기준과 방향이 하나씩 있다', () => {
  const pairs = SORT_OPTIONS.map(({ sort, order }) => `${sort} ${order}`);
  assert.equal(new Set(pairs).size, 8);
  assert.equal(pairs[0], `${DEFAULT_FILTERS.sort} ${DEFAULT_FILTERS.order}`);
});

test('너비에 맞춰 열 수를 정한다', () => {
  assert.deepEqual([0, 100, 328, 1200].map((width) => gridLayout(width).columns), [1, 1, 2, 5]);
  assert.ok(gridLayout(1200).rowHeight > 0);
});

test('썸네일을 키우면 열 수가 줄고 행 높이가 늘어난다', () => {
  for (const width of [360, 1200]) {
    const small = gridLayout(width, 140);
    const medium = gridLayout(width);
    const large = gridLayout(width, 400);
    assert.ok(small.columns > medium.columns && medium.columns > large.columns);
    assert.ok(small.rowHeight < medium.rowHeight && medium.rowHeight < large.rowHeight);
  }
});

test('저장된 썸네일 크기를 읽는다', () => {
  assert.deepEqual(['small', 'medium', 'large'].map(parseThumbSize), [150, 210, 320], '세 단계로 고르던 때의 값');
  assert.deepEqual([260, 20, 9999].map(parseThumbSize), [260, 140, 400]);
  assert.deepEqual([undefined, null, 'huge', NaN, {}].map(parseThumbSize), [210, 210, 210, 210, 210]);
});

test('보이는 행에 필요한 페이지만 고른다', () => {
  assert.deepEqual(pagesForRows([0, 1, 2], 5, 10_000), [0]);
  assert.deepEqual(pagesForRows([0, 1000], 5, 10_000), [0, 50]);
  assert.deepEqual(pagesForRows([14], 7, 10_000), [0, 1], '한 행이 두 페이지에 걸친다');
  assert.deepEqual(pagesForRows([33], 3, 100), [0], '마지막 행은 전체 개수를 넘지 않는다');
  assert.deepEqual(pagesForRows([0], 5, 0), []);
});

test('격자 안에서 키보드로 이동한다', () => {
  // 0 1 2 3 / 4 5 6 7 / 8 9
  const grid = { columns: 4, count: 10, pageRows: 2 };
  const move = (key: string, index: number) => moveIndex(key, index, grid);
  assert.deepEqual([move('ArrowLeft', 0), move('ArrowRight', 3), move('ArrowRight', 9)], [0, 4, 9]);
  assert.deepEqual([move('ArrowUp', 2), move('ArrowUp', 6), move('ArrowDown', 1)], [2, 2, 5]);
  assert.deepEqual([move('ArrowDown', 7), move('ArrowDown', 8)], [9, 8], '덜 찬 마지막 행');
  assert.deepEqual([move('PageDown', 1), move('PageDown', 5), move('PageUp', 9), move('PageUp', 5)], [9, 9, 1, 1]);
  assert.deepEqual([move('Home', 7), move('End', 0), move('a', 3)], [0, 9, null]);
  assert.equal(moveIndex('End', 0, { columns: 4, count: 0 }), null);
});

test('추천 후보에 맞는 장면을 찾는다', () => {
  assert.deepEqual([nearestTile([1, 3, 5], 3), nearestTile([1, 3, 5], 4.4), nearestTile([], 1)], [1, 2, -1]);
});

test('짧은 영상은 장면 시각을 소수점까지 표시한다', () => {
  assert.equal(formatSceneTime(65, [0, 30, 60, 90]), '1:05');
  assert.equal(formatSceneTime(59.96, [59, 59.5, 60]), '0:59.9');
  assert.equal(formatSceneTime(0.04, [0, 0.04, 0.08]), '0:00.04');
  assert.equal(formatSceneTime(0, [0]), '0:00');
});

test('읽기 실패 이유에서 내부 표기를 뺀다', () => {
  assert.equal(readableError('[mov,mp4 @ 000001fa45752880] moov atom not found\nD:\\a [b].mp4: Invalid data'), 'moov atom not found\nD:\\a [b].mp4: Invalid data');
  assert.deepEqual([readableError(null), readableError('')], ['이유를 알 수 없습니다.', '이유를 알 수 없습니다.']);
});

test('작업 표시줄에 나오지 않는 실패를 알린다', () => {
  const job = (id: string, patch: Partial<Job>): Job => ({
    id, type: 'generate', label: id, status: 'done', processed: 0, total: null, message: null, error: null, createdAt: 0, finishedAt: 1, ...patch,
  });
  const failedScan = job('scan', { type: 'scan', status: 'failed', error: '폴더 없음' });

  assert.deepEqual(summarizeJobs([job('g', { status: 'queued', finishedAt: null }), failedScan]), {
    scanning: false,
    generating: true,
    problems: [{ id: 'scan', text: 'scan 실패: 폴더 없음' }],
  });
  assert.deepEqual(summarizeJobs([failedScan]).problems, [], '작업 표시줄이 이미 보여준다');
  assert.equal(summarizeJobs([job('g', { message: '완료 2, 실패 1 (a.mp4: 오류)' })]).problems.length, 1);
  assert.equal(summarizeJobs([job('new', { message: '완료 1, 실패 0' }), job('old', { message: '완료 0, 실패 1 (a)' })]).problems.length, 0);
  const failedGenerate = job('gen-fail', { status: 'failed', error: 'ffmpeg 없음' });
  const latestFaces = job('faces', { type: 'faces', status: 'done', finishedAt: 2 });
  assert.deepEqual(summarizeJobs([latestFaces, failedGenerate]).problems, [{ id: 'gen-fail', text: 'gen-fail 실패: ffmpeg 없음' }]);
  assert.deepEqual(summarizeJobs([failedGenerate]).problems, [], '작업 표시줄이 이미 보여준다');
});

test('이어서 나온 얼굴을 한 구간으로 묶는다', () => {
  const at = (...times: number[]) => times.map((timeSec) => ({ timeSec }));
  // 100장면이면 장면 간격은 10초다.
  const times = toAppearances(at(500, 5, 15, 45, 95), 1000);
  assert.deepEqual(times, [{ startSec: 5, endSec: 45 }, { startSec: 95, endSec: 95 }, { startSec: 500, endSec: 500 }]);
  assert.deepEqual(times.map(appearanceLabel), ['0:05~0:45', '1:35', '8:20']);
  assert.equal(toAppearances(at(0.1, 0.2, 0.9), null).length, 1);
  assert.deepEqual(toAppearances([], 10), []);
});
