import assert from 'node:assert/strict';
import { existsSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { API, DEFAULT_SETTINGS } from '@tvm/shared';
import { createTestApp } from '../../core/testing.ts';
import { openVideo, trashVideos } from './videos.ts';
import { createRecycleBin } from './windows.ts';

test('설정의 타입, 범위, 알 수 없는 키와 잘못된 실행 파일은 저장하지 않는다', async (t) => {
  const { app, deps, videosDir } = await createTestApp(t);
  const patch = (payload: object) => app.inject({ method: 'PATCH', url: API.settings, payload });
  const fake = join(videosDir, 'ffmpeg.exe');
  writeFileSync(fake, '가짜');
  for (const invalid of [
    [], { unknown: 1 }, { frameCount: 9 }, { frameCount: 401 }, { frameCount: 20.5 },
    { tileSize: 79 }, { tileSize: 481 }, { tileSize: '100' }, { ffmpegConcurrency: 0 },
    { ffmpegConcurrency: 17 }, { similarityThreshold: 0.49 }, { similarityThreshold: 1.01 },
    { videoExtensions: ['*'] }, { videoExtensions: [1] }, { videoExtensions: [] },
    { ffmpegPath: false }, { ffprobePath: join(videosDir, 'ffprobe.exe') }, { tileSize: 90, ffmpegPath: fake },
    { autoAnalyzePeople: 'true' }, { autoAnalyzePeople: 1 }, { autoAnalyzePeople: null },
    { hoverMode: 'video' }, { hoverMode: null }, { hoverUnit: 'toString' }, { hoverUnit: 1 },
    { hoverAmount: 1 }, { hoverAmount: 401 }, { hoverAmount: 20.5 }, { hoverAmount: '20' },
    { hoverAmount: 0, hoverUnit: 'percent' }, { hoverAmount: 101, hoverUnit: 'percent' },
    { hoverIntervalSec: 0.1 }, { hoverIntervalSec: 5.1 },
  ]) assert.equal((await patch(invalid)).statusCode, 400, JSON.stringify(invalid));
  assert.deepEqual((await app.inject(API.settings)).json(), DEFAULT_SETTINGS);
  const saved = await patch({
    ffmpegPath: deps.ffmpeg.locate('ffmpeg') ?? '', ffprobePath: deps.ffmpeg.locate('ffprobe') ?? '',
    videoExtensions: [' MP4 ', '.mKv', '.mp4'], frameCount: 10, tileSize: 480,
    ffmpegConcurrency: 16, similarityThreshold: 0.5, autoAnalyzePeople: false,
  });
  assert.equal(saved.statusCode, 200, saved.body);
  assert.deepEqual(saved.json().videoExtensions, ['.mp4', '.mkv']);
  assert.equal(saved.json().autoAnalyzePeople, false);
  assert.equal((await patch({ hoverAmount: 200, hoverMode: 'auto', hoverIntervalSec: 0.5 })).statusCode, 200);
  assert.equal((await patch({ hoverUnit: 'percent' })).statusCode, 400, '저장된 200은 %로 쓸 수 없다');
  assert.equal((await patch({ hoverUnit: 'percent', hoverAmount: 1 })).statusCode, 200);
  assert.equal((await patch({ hoverUnit: 'count' })).statusCode, 400, '저장된 1은 개수로 쓸 수 없다');
  const restored = await patch({ ffmpegPath: '', ffprobePath: '', autoAnalyzePeople: true });
  assert.equal(restored.statusCode, 200);
  assert.equal(restored.json().autoAnalyzePeople, true);
});

test('상태는 두 도구의 버전과 생성물 합계만 표시한다', async (t) => {
  const { app, deps } = await createTestApp(t);
  writeFileSync(join(deps.paths.coversDir, 'a.jpg'), '123');
  writeFileSync(join(deps.paths.spritesDir, 'b.jpg'), '45');
  const status = (await app.inject(API.status)).json();
  assert.equal(status.cacheBytes, 5);
  assert.equal(status.dataDir, deps.paths.dataDir);
  for (const tool of ['ffmpeg', 'ffprobe'] as const) {
    if (deps.ffmpeg.locate(tool)) assert.ok(status[tool].version.startsWith(tool + ' version '));
    else assert.equal(status[tool], null);
  }
});

async function fixture(t: TestContext) {
  const { app, deps, videosDir } = await createTestApp(t);
  deps.db.prepare('INSERT INTO folders VALUES(1, ?, 0, NULL)').run(videosDir);
  function add(id: number, name: string) {
    const path = join(videosDir, name);
    writeFileSync(path, '영상');
    const info = statSync(path);
    deps.db.prepare('INSERT INTO videos(id,folder_id,path,file_name,size_bytes,mtime_ms,added_at) VALUES(?,1,?,?,?,?,0)')
      .run(id, path, name, info.size, Math.trunc(info.mtimeMs));
    deps.db.prepare('INSERT INTO video_assets(video_id,cover_file,sprite_file) VALUES(?,?,?)')
      .run(id, id + '.jpg', id + '.jpg');
    for (const dir of [deps.paths.coversDir, deps.paths.spritesDir]) writeFileSync(join(dir, id + '.jpg'), '사진');
    return path;
  }
  return { app, deps, add };
}

test('열기와 탐색기는 DB의 파일 경로만 사용한다', async (t) => {
  const { app, deps, add } = await fixture(t);
  const path = add(1, '영상 [1], 공백 & 이름.MP4');
  add(2, '제외.txt');
  for (const action of ['open', 'reveal'] as const) {
    const post = (id: number) => app.inject({ method: 'POST', url: API[action](id), payload: { path } });
    assert.equal((await post(999)).statusCode, 404);
    assert.equal((await post(2)).statusCode, 400);
    const calls: string[][] = [];
    await openVideo(deps, '1', action, async (...args) => { calls.push(args); });
    assert.deepEqual(calls, [[path, action]]);
  }
});

test('휴지통은 변경된 파일과 이동 실패를 보존하고 성공한 항목만 정리한다', async (t) => {
  const { app, deps, add } = await fixture(t);
  const good = add(1, '시험 [1], &.mp4');
  writeFileSync(add(2, '크기.mp4'), '변경된 영상');
  add(3, '시각.mp4');
  deps.db.exec('UPDATE videos SET mtime_ms = 0 WHERE id=3');
  const fail = add(4, '실패.mp4');
  add(5, '그대로.mp4');
  const moved: string[] = [];
  const result = await trashVideos(deps, { ids: [2, 3, 4, 1, 5, 1, 999] }, {
    async check() {},
    async move(path) {
      moved.push(path);
      if (path === fail) throw new Error('이동 거부');
      if (path === good) renameSync(path, path + '.moved');
    },
  });
  assert.deepEqual(moved, [fail, good, deps.videos.get(5)!.path]);
  assert.deepEqual(result.trashed, [1]);
  assert.deepEqual(result.failed.map((f) => f.id), [2, 3, 4, 5, 999]);
  for (const id of [1, 2, 3, 4, 5]) {
    assert.equal(Boolean(deps.videos.get(id)), id !== 1);
    for (const dir of [deps.paths.coversDir, deps.paths.spritesDir]) {
      assert.equal(existsSync(join(dir, id + '.jpg')), id !== 1);
    }
  }
  await assert.rejects(createRecycleBin().check('\\\\server\\share\\video.mp4'));
  for (const ids of [[], ['2'], [0], [1.2]]) {
    assert.equal((await app.inject({ method: 'POST', url: API.trash, payload: { ids } })).statusCode, 400);
  }
});

test('휴지통 검사 중 DB 경로가 바뀌면 원본과 새 파일을 모두 보존한다', async (t) => {
  const { deps, add } = await fixture(t);
  const path = add(1, '기존.mp4');
  const replacement = join(deps.paths.dataDir, '변경.mp4');
  writeFileSync(replacement, '영상');
  let called = false;
  const result = await trashVideos(deps, { ids: [1] }, {
    async check() {
      deps.db.prepare('UPDATE videos SET path = ? WHERE id = 1').run(replacement);
    },
    async move() { called = true; },
  });
  assert.equal(called, false);
  assert.equal(result.failed[0]?.id, 1);
  assert.ok(existsSync(path) && existsSync(replacement));
  assert.equal(deps.videos.get(1)?.path, replacement);
});
