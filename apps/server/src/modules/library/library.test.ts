import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { API, type Folder, type VideoListResult } from '@tvm/shared';
import { createTestApp } from '../../core/testing.ts';
import { parseProbe } from './probe.ts';

async function setup(t: TestContext) {
  const ctx = await createTestApp(t);
  const { app, deps, videosDir } = ctx;
  deps.settings.update({ autoAnalyzePeople: false });
  const addFolder = (path: string) => app.inject({ method: 'POST', url: API.folders, payload: { path } });
  return {
    ...ctx,
    addFolder,
    async scan() {
      const response = await app.inject({ method: 'POST', url: API.scan });
      assert.equal(response.statusCode, 200, response.body);
      await deps.jobs.idle();
      return deps.jobs.list()[0]!;
    },
    async list(query = '') {
      const response = await app.inject({ url: `${API.videos}?${query}` });
      assert.equal(response.statusCode, 200, response.body);
      return response.json<VideoListResult>();
    },
    folder: async () => (await addFolder(videosDir)).json<Folder>(),
  };
}

test('하위 폴더까지 스캔해 영상 정보를 저장하고, 손상된 파일은 오류로 남긴다', async (t) => {
  const { makeVideo, videosDir, folder, scan, list, app } = await setup(t);
  makeVideo('가 나.mp4');
  makeVideo('sub/b.MKV', { seconds: 3, size: '180x320' });
  writeFileSync(join(videosDir, 'broken.mp4'), 'not a video');
  writeFileSync(join(videosDir, 'note.txt'), 'x');
  await folder();
  assert.equal((await scan()).status, 'done');

  const { items, total } = await list('sort=fileName&order=asc');
  assert.equal(total, 3);
  assert.deepEqual(items.map((v) => [v.fileName, v.status]), [['b.MKV', 'ok'], ['broken.mp4', 'error'], ['가 나.mp4', 'ok']]);
  const b = items[0]!;
  assert.deepEqual([b.width, b.height, b.fps, Math.round(b.durationSec!)], [180, 320, 10, 3]);
  assert.ok(items[1]!.error);
  assert.equal((await app.inject({ url: API.video(b.id) })).json().path, b.path);
});

test('다시 스캔하면 변경, 이동, 삭제를 구분하고 이동한 영상의 id를 유지한다', async (t) => {
  const { makeVideo, videosDir, folder, scan, list, deps } = await setup(t);
  const moved = makeVideo('move.mp4');
  const changed = makeVideo('change.mp4', { seconds: 1 });
  const gone = makeVideo('gone.mp4', { source: 'smptebars' });
  await folder();
  await scan();
  const before = new Map((await list()).items.map((v) => [v.fileName, v]));

  mkdirSync(join(videosDir, 'new'));
  renameSync(moved, join(videosDir, 'new', 'renamed.mp4'));
  rmSync(gone);
  copyFileSync(makeVideo('tmp.avi', { seconds: 4 }), changed);
  rmSync(join(videosDir, 'tmp.avi'));
  const job = await scan();
  assert.match(job.message!, /추가 0, 변경 1, 이동 1, 없어짐 1, 읽기 실패 0/);

  const after = new Map((await list()).items.map((v) => [v.fileName, v]));
  assert.equal(after.get('renamed.mp4')!.id, before.get('move.mp4')!.id);
  assert.equal(Math.round(after.get('change.mp4')!.durationSec!), 4);
  assert.equal(after.get('gone.mp4')!.status, 'missing');

  assert.match((await scan()).message!, /추가 0, 변경 0, 이동 0, 없어짐 0/);
  assert.equal(deps.db.prepare('SELECT COUNT(*) AS n FROM videos').get()!.n, 3);
});

test('같은 내용의 복사본은 이동으로 오해하지 않고 새로 추가한다', async (t) => {
  const { makeVideo, videosDir, folder, scan, list } = await setup(t);
  const file = makeVideo('a.mp4');
  await folder();
  await scan();
  copyFileSync(file, join(videosDir, 'copy.mp4'));
  assert.match((await scan()).message!, /추가 1, 변경 0, 이동 0/);
  const { items } = await list();
  assert.equal(items.length, 2);
  assert.equal(items[0]!.quickHash, items[1]!.quickHash);
});

test('폴더 자체를 읽지 못하면 영상을 사라진 것으로 처리하지 않는다', async (t) => {
  const { makeVideo, videosDir, folder, scan, list } = await setup(t);
  makeVideo('a.mp4');
  await folder();
  await scan();
  renameSync(videosDir, `${videosDir}-offline`);
  const job = await scan();
  assert.equal(job.status, 'failed');
  assert.match(job.error!, /폴더를 읽을 수 없습니다/);
  assert.equal((await list()).items[0]!.status, 'ok');
});

test('겹치는 폴더와 잘못된 경로를 거부하고, 제거하면 기록만 지운다', async (t) => {
  const { makeVideo, videosDir, addFolder, folder, scan, list, app } = await setup(t);
  makeVideo('sub/a.mp4');
  const { id } = await folder();
  assert.equal((await addFolder(join(videosDir, 'sub'))).statusCode, 409);
  assert.equal((await addFolder(videosDir.toUpperCase())).statusCode, 409);
  assert.equal((await addFolder(join(videosDir, 'none'))).statusCode, 400);
  assert.equal((await addFolder('relative')).statusCode, 400);
  await scan();
  assert.equal((await app.inject({ method: 'DELETE', url: API.folder(id) })).statusCode, 200);
  assert.equal((await list()).total, 0);
  assert.equal((await app.inject({ method: 'DELETE', url: API.folder(id) })).statusCode, 404);
});

test('검색어의 특수문자를 글자 그대로 찾고 페이지를 나눈다', async (t) => {
  const { deps, list, app } = await setup(t);
  deps.db.exec(`
    INSERT INTO folders VALUES (1, 'X:\\v', 0, NULL);
    INSERT INTO videos (folder_id, path, file_name, size_bytes, mtime_ms, added_at) VALUES
      (1, 'X:\\v\\1', '100% real.mp4', 3, 0, 0), (1, 'X:\\v\\2', '100 real.mp4', 1, 0, 0), (1, 'X:\\v\\3', 'other.mp4', 2, 0, 0);`);
  assert.deepEqual((await list('search=100%25%20REAL')).items.map((v) => v.fileName), ['100% real.mp4']);
  const page = await list('sort=sizeBytes&order=asc&limit=1&offset=1');
  assert.deepEqual([page.total, page.items[0]!.fileName], [3, 'other.mp4']);
  assert.equal((await app.inject({ url: `${API.videos}?sort=path` })).statusCode, 400);
});

test('등록한 순서와 상관없이 파일 수정일로 정렬하고, 기본은 최근 수정한 순이다', async (t) => {
  const { deps, list, app } = await setup(t);
  deps.db.exec(`
    INSERT INTO folders VALUES (1, 'X:\\v', 0, NULL);
    INSERT INTO videos (folder_id, path, file_name, size_bytes, mtime_ms, added_at) VALUES
      (1, 'X:\\v\\1', 'new.mp4', 1, 30, 1), (1, 'X:\\v\\2', 'middle.mp4', 1, 20, 2), (1, 'X:\\v\\3', 'old.mp4', 1, 10, 3);`);
  const names = async (query?: string) => (await list(query)).items.map((v) => v.fileName);
  assert.deepEqual(await names(), ['new.mp4', 'middle.mp4', 'old.mp4']);
  assert.deepEqual(await names('sort=mtimeMs&order=asc'), ['old.mp4', 'middle.mp4', 'new.mp4']);
  assert.equal((await app.inject({ url: `${API.videos}?sort=addedAt` })).statusCode, 400);
});

test('회전된 영상은 가로세로를 바꾸고 첨부 그림은 영상으로 보지 않는다', () => {
  const meta = parseProbe({
    streams: [
      { codec_type: 'video', codec_name: 'mjpeg', width: 10, height: 10, disposition: { attached_pic: 1 } },
      { codec_type: 'video', codec_name: 'h264', width: 1920, height: 1080, avg_frame_rate: '30000/1001', side_data_list: [{ rotation: -90 }] },
    ],
    format: { duration: '12.5' },
  });
  assert.deepEqual([meta.width, meta.height, meta.fps, meta.durationSec, meta.audioCodec], [1080, 1920, 29.97, 12.5, null]);
  assert.throws(() => parseProbe({ streams: [{ codec_type: 'audio' }] }), /영상 스트림이 없습니다/);
});
