import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { API, type Job, type SetupStatus } from '@tvm/shared';
import { MARKER } from '../../core/image-dir.ts';
import { createTestApp } from '../../core/testing.ts';
import { moveImages } from './images.ts';

const KINDS = ['covers', 'sprites', 'faces'] as const;

async function setup(t: TestContext, count = 3) {
  const ctx = await createTestApp(t);
  const { app, deps, videosDir } = ctx;
  deps.db.prepare('INSERT INTO folders VALUES(1, ?, 0, NULL)').run(videosDir);
  for (let id = 1; id <= count; id++) {
    const path = join(videosDir, `${id}.mp4`);
    writeFileSync(path, '영상');
    const info = statSync(path);
    deps.db.prepare('INSERT INTO videos(id,folder_id,path,file_name,size_bytes,mtime_ms,added_at,duration_sec) VALUES(?,1,?,?,?,?,0,1)')
      .run(id, path, `${id}.mp4`, info.size, Math.trunc(info.mtimeMs));
    deps.db.prepare("INSERT INTO video_assets(video_id,cover_file,cover_source,sprite_file) VALUES(?,?,'upload',?)").run(id, `${id}.jpg`, `${id}.jpg`);
    for (const kind of KINDS) writeFileSync(join(deps.paths.dataDir, kind, `${id}.jpg`), `${kind} ${id}`);
  }
  const outside = join(dirname(videosDir), '다른 드라이브');
  mkdirSync(outside);
  const list = (root: string) => KINDS.flatMap((kind) => (existsSync(join(root, kind)) ? readdirSync(join(root, kind)).map((name) => `${kind}/${name}`) : [])).sort();
  return {
    ...ctx,
    outside,
    target: join(outside, 'thumb-video-manager'),
    list,
    all: KINDS.flatMap((kind) => Array.from({ length: count }, (_, i) => `${kind}/${i + 1}.jpg`)).sort(),
    post: (payload: object) => app.inject({ method: 'POST', url: API.imageLocation, payload }),
    get: async <T>(url: string) => (await app.inject(url)).json() as T,
    async lastJob(): Promise<Job> {
      await deps.jobs.idle();
      return deps.jobs.list()[0]!;
    },
  };
}

test('이미지를 새 폴더로 옮기고 이전 이미지를 지운 뒤, 다시 데이터 폴더로 되돌린다', async (t) => {
  const { app, deps, outside, target, list, all, post, get, lastJob } = await setup(t);
  const { dataDir } = deps.paths;
  const response = await post({ path: `  ${outside}  ` });
  assert.equal(response.statusCode, 200, response.body);
  const job = await lastJob();
  assert.deepEqual([job.type, job.status, job.processed, job.message], ['images', 'done', all.length, `이미지 ${all.length}개를 옮겼습니다.`]);
  assert.deepEqual(list(target), all);
  assert.deepEqual(list(dataDir), []);
  assert.ok(existsSync(deps.paths.dbFile), 'DB는 데이터 폴더에 남는다');
  assert.equal(readFileSync(join(target, 'covers', '2.jpg'), 'utf8'), 'covers 2');
  assert.equal((await app.inject(API.cover(2))).body, 'covers 2');
  assert.deepEqual(await get<SetupStatus>(API.setup).then(({ imageDir, imageDirIsDefault, imagesAvailable }) => [imageDir, imageDirIsDefault, imagesAvailable]), [target, false, true]);

  assert.equal((await post({ path: outside })).statusCode, 400, '같은 위치');
  assert.equal((await post({ path: '' })).statusCode, 200);
  assert.equal((await lastJob()).status, 'done');
  assert.deepEqual(list(dataDir), all);
  assert.equal(deps.settings.get().imageDir, '');
  assert.deepEqual(readdirSync(outside), [], '앱이 만든 폴더까지 지운다');
});

test('쓸 수 없는 위치는 옮기기 전에 거부한다', async (t) => {
  const { deps, outside, target, list, all, post } = await setup(t);
  writeFileSync(join(outside, 'file.txt'), '');
  mkdirSync(target);
  writeFileSync(join(target, '사용자 파일.txt'), '');
  for (const [path, status] of [
    ['images', 400], [join(outside, '없는 폴더'), 400], [join(outside, 'file.txt'), 400],
    [deps.paths.dataDir, 400], ['', 400], [deps.paths.coversDir, 400], [outside, 409], [target, 409],
  ] as const) assert.equal((await post({ path })).statusCode, status, path);
  assert.equal((await post({})).statusCode, 400);
  assert.equal(deps.jobs.list().length, 0);
  assert.deepEqual(list(deps.paths.dataDir), all);
  assert.deepEqual(readdirSync(target), ['사용자 파일.txt']);
});

test('공간이 부족하거나 복사에 실패하거나 취소하면 이전 위치를 그대로 쓴다', async (t) => {
  const { deps, outside, target, list, all, post, lastJob } = await setup(t, 40);
  const unchanged = (label: string) => {
    assert.equal(deps.settings.get().imageDir, '', label);
    assert.deepEqual(list(deps.paths.dataDir), all, label);
  };
  await moveImages(deps, { path: outside }, async () => 1000);
  assert.match((await lastJob()).error!, /공간이 부족합니다/);
  unchanged('공간 부족');
  assert.deepEqual(readdirSync(outside), []);

  const cancel = deps.jobs.subscribe((job) => { if (job.processed >= 5) deps.jobs.cancel(job.id); });
  await post({ path: outside });
  assert.equal((await lastJob()).status, 'cancelled');
  cancel();
  unchanged('취소');
  assert.deepEqual(readdirSync(outside), []);

  // 이전에 옮기다 남은 폴더에 같은 이름의 폴더가 있어 복사할 수 없는 경우
  mkdirSync(join(target, 'sprites', '7.jpg'), { recursive: true });
  writeFileSync(join(target, MARKER), deps.paths.dataDir);
  await post({ path: outside });
  assert.equal((await lastJob()).status, 'failed');
  unchanged('복사 실패');
  assert.deepEqual(list(target), ['sprites/7.jpg'], '복사한 이미지는 치운다');
});

test('옮기는 동안 지운 이미지는 새 폴더에 남지 않고, 커버와 얼굴 데이터 변경은 막는다', async (t) => {
  const { app, deps, outside, target, list, all, post, lastJob } = await setup(t, 40);
  const blocked: Promise<number>[] = [];
  let deleted = false;
  deps.jobs.subscribe((job) => {
    if (deleted || job.processed < all.length - 10) return;
    deleted = true;
    rmSync(join(deps.paths.dataDir, 'faces', '1.jpg'));
    rmSync(join(deps.paths.dataDir, 'faces', '40.jpg'));
    blocked.push(app.inject({ method: 'DELETE', url: API.peopleData }).then((r) => r.statusCode));
    blocked.push(post({ path: '' }).then((r) => r.statusCode));
  });
  await post({ path: outside });
  assert.equal((await lastJob()).status, 'done');
  assert.ok(deleted);
  assert.deepEqual(await Promise.all(blocked), [409, 409]);
  assert.deepEqual(list(target), all.filter((file) => file !== 'faces/1.jpg' && file !== 'faces/40.jpg'));
  assert.deepEqual(list(deps.paths.dataDir), []);
});

test('저장 폴더가 사라지면 새로 만들지 않고 멈추며, 다시 연결하면 그대로 쓴다', async (t) => {
  const { app, deps, outside, target, list, all, post, get, lastJob } = await setup(t);
  await post({ path: outside });
  await lastJob();
  const unplugged = `${outside} 분리됨`;
  renameSync(outside, unplugged);

  assert.equal((await get<SetupStatus>(API.setup)).imagesAvailable, false);
  assert.equal((await app.inject(API.status)).statusCode, 200);
  for (const url of [API.generate, API.analyzePeople]) {
    await app.inject({ method: 'POST', url });
    assert.match((await lastJob()).error!, /이미지 저장 폴더를 사용할 수 없습니다/, url);
  }
  const image = await deps.ffmpeg.run('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=red:s=64x64', '-frames:v', '1', '-c:v', 'png', '-f', 'image2pipe', '-']);
  const upload = await app.inject({ method: 'PUT', url: API.cover(1), payload: image.stdout, headers: { 'content-type': 'image/png' } });
  assert.equal(upload.statusCode, 503, upload.body);
  for (const url of [API.folder(1), API.peopleData]) assert.equal((await app.inject({ method: 'DELETE', url })).statusCode, 503, url);
  assert.ok(deps.videos.get(1));
  assert.ok(!existsSync(outside), '폴더를 만들지 않는다');

  // 같은 이름의 다른 드라이브가 연결된 경우
  mkdirSync(join(target, 'covers'), { recursive: true });
  assert.equal((await get<SetupStatus>(API.setup)).imagesAvailable, false);
  rmSync(outside, { recursive: true });

  renameSync(unplugged, outside);
  assert.equal((await get<SetupStatus>(API.setup)).imagesAvailable, true);
  assert.deepEqual(list(target), all);

  renameSync(outside, unplugged);
  assert.equal((await post({ path: '' })).statusCode, 409);
  assert.equal((await post({ path: '', abandon: true })).statusCode, 200);
  assert.equal((await lastJob()).status, 'done');
  assert.equal(deps.settings.get().imageDir, '');
  assert.deepEqual(list(join(unplugged, 'thumb-video-manager')), all, '이전 이미지는 건드리지 않는다');
});

test('앱이 설치된 폴더 안에는 저장할 수 없다', async (t) => {
  const { post } = await setup(t);
  const response = await post({ path: dirname(process.execPath) });
  assert.equal(response.statusCode, 400);
  assert.match(response.json().error, /앱이 설치된 폴더/);
});

test('저장 위치는 설정 저장으로 바꿀 수 없고, 복사한 경로의 큰따옴표는 뺀다', async (t) => {
  const { app, deps, outside } = await setup(t);
  const patch = (payload: object) => app.inject({ method: 'PATCH', url: API.settings, payload });
  assert.equal((await patch({ imageDir: outside })).statusCode, 400);
  const ffmpeg = deps.ffmpeg.locate('ffmpeg')!;
  const saved = await patch({ ffmpegPath: `"${ffmpeg}"` });
  assert.equal(saved.statusCode, 200, saved.body);
  assert.equal(saved.json().ffmpegPath, ffmpeg);
});
