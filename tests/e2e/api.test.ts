import assert from 'node:assert/strict';
import { test } from 'node:test';
import { API } from '@tvm/shared';
import { createTestApp } from '../../apps/server/src/core/testing.ts';

const NONE = 999;

/** [메서드, 경로, 본문, 기대 상태]. 플레이어, 탐색기, 휴지통, 영구 삭제는 실제로 동작하지 않도록 없는 영상으로 호출한다. */
const CASES: Record<keyof typeof API, [method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, body: object | null, status: number][]> = {
  folders: [
    ['GET', API.folders, null, 200],
    ['POST', API.folders, { path: 'relative' }, 400],
  ],
  folder: [['DELETE', API.folder(NONE), null, 404]],
  scan: [['POST', API.scan, {}, 400]],
  videos: [['GET', API.videos, null, 200]],
  video: [['GET', API.video(NONE), null, 404]],
  generate: [['POST', API.generate, {}, 200]],
  cover: [
    ['GET', API.cover(NONE), null, 404],
    ['POST', API.cover(NONE), { timeSec: 0 }, 404],
    ['PUT', API.cover(NONE), {}, 404],
  ],
  coverCandidates: [['GET', API.coverCandidates(NONE), null, 404]],
  sprite: [['GET', API.sprite(NONE), null, 404]],
  groups: [
    ['GET', API.groups, null, 200],
    ['POST', API.groups, { name: ' ' }, 400],
  ],
  group: [
    ['PATCH', API.group(NONE), { name: 'a' }, 404],
    ['DELETE', API.group(NONE), null, 404],
  ],
  groupFolders: [['POST', API.groupFolders(NONE), { path: 'C:\\a', included: true }, 404]],
  groupVideos: [['POST', API.groupVideos(NONE), { videoIds: [NONE], included: true }, 404]],
  videoGroups: [['GET', API.videoGroups(NONE), null, 404]],
  folderTree: [['GET', API.folderTree, null, 200]],
  dedupe: [['POST', API.dedupe, null, 200]],
  duplicates: [['GET', API.duplicates, null, 200]],
  ignoreDuplicate: [['POST', API.ignoreDuplicate(NONE), null, 404]],
  deleteDuplicates: [['POST', API.deleteDuplicates, { videos: [{ id: NONE, path: 'C:\\none.mp4', sizeBytes: 1, mtimeMs: 1 }] }, 409]],
  // 모델을 내려받지 않도록 영상이 없는 상태에서 호출한다.
  analyzePeople: [['POST', API.analyzePeople, {}, 200]],
  people: [['GET', API.people, null, 200]],
  person: [
    ['GET', API.person(NONE), null, 404],
    ['PATCH', API.person(NONE), { name: 'a' }, 404],
  ],
  mergePeople: [['POST', API.mergePeople(NONE), { personIds: [NONE + 1] }, 404]],
  moveTracks: [['POST', API.moveTracks(NONE), { trackIds: [NONE], targetId: null }, 404]],
  peopleSuggestions: [['GET', API.peopleSuggestions, null, 200]],
  peopleDistinct: [['POST', API.peopleDistinct, { a: NONE, b: NONE + 1 }, 404]],
  excludeFaces: [['POST', API.excludeFaces, { faceIds: [NONE], excluded: true }, 200]],
  peopleExclusions: [['POST', API.peopleExclusions, { videoIds: [NONE], excluded: true }, 200]],
  // 앞에서 시작한 분석이 끝났는지에 따라 달라지지 않도록 따로 확인한다.
  peopleData: [],
  videoPeople: [['GET', API.videoPeople(NONE), null, 404]],
  videoPerson: [['DELETE', API.videoPerson(NONE, NONE), null, 404]],
  faceSheet: [['GET', API.faceSheet(NONE), null, 404]],
  setup: [['GET', API.setup, null, 200]],
  imageLocation: [['POST', API.imageLocation, { path: 'relative' }, 400]],
  // 이미지가 아닌 본문은 얼굴 모델을 준비하기 전에 거부한다.
  searchVideos: [['POST', API.searchVideos, {}, 415]],
  searchPeople: [['POST', API.searchPeople, {}, 415]],
  settings: [
    ['GET', API.settings, null, 200],
    ['PATCH', API.settings, {}, 200],
  ],
  status: [['GET', API.status, null, 200]],
  open: [['POST', API.open(NONE), null, 404]],
  reveal: [['POST', API.reveal(NONE), null, 404]],
  trash: [['POST', API.trash, { ids: [NONE] }, 200]],
  jobs: [['GET', API.jobs, null, 200]],
  // 끝나지 않는 응답이라 아래에서 따로 확인한다.
  jobEvents: [],
  cancelJob: [['POST', API.cancelJob('none'), null, 404]],
};

test('모든 API가 구현되어 있고 계약에 적힌 경로로 응답한다', async (t) => {
  const { app, deps } = await createTestApp(t);
  const missing = await app.inject({ url: '/api/none' });
  for (const [method, url, payload, status] of Object.values(CASES).flat()) {
    const response = await app.inject({ method, url, ...(payload && { payload }) });
    assert.equal(response.statusCode, status, `${method} ${url}: ${response.body}`);
    // 등록되지 않은 경로의 404와 구분한다.
    assert.notEqual(response.body, missing.body, `${method} ${url}`);
  }

  await deps.jobs.idle();
  assert.equal((await app.inject({ method: 'DELETE', url: API.peopleData })).statusCode, 200);

  const { port } = new URL(await app.listen({ host: '127.0.0.1', port: 0 }));
  const abort = new AbortController();
  const events = await fetch(`http://127.0.0.1:${port}${API.jobEvents}`, { signal: abort.signal });
  assert.equal(events.status, 200);
  assert.equal(events.headers.get('content-type'), 'text/event-stream');
  abort.abort();
});
