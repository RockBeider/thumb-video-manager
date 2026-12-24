import assert from 'node:assert/strict';
import { appendFileSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { API, FACE_SHEET, type Job, type Person, type PersonDetail, type VideoListResult, type VideoPeople } from '@tvm/shared';
import type { DetectedFace, FaceEngine, FrameExtractor } from '../../core/contracts.ts';
import { createTestApp } from '../../core/testing.ts';
import { assignPeople, sharedScenePairs } from './assign.ts';
import { normalize } from './engine.ts';
import { MIN_CENTER_VIDEOS, readSpace } from './space.ts';
import { rebuildTracks, summarize } from './tracks.ts';
import { dot, fromBlob, toBlob } from './vector.ts';

/** 영상 이름에 적힌 사람이 모든 장면에 나온다. 예: "1-a+b.mp4"는 a와 b가 함께 나온다. 느낌표가 붙으면 마스크를 썼다. */
const peopleIn = (fileName: string) => basename(fileName, '.mp4').split('-')[1]?.split('+').filter(Boolean) ?? [];

/** 글자마다 방향이 다른 특징값. 대문자는 같은 글자의 소문자와 0.5만큼만 닮았다. */
function embeddingOf(person: string): Float32Array {
  const vector = new Array<number>(64).fill(0);
  const index = person.toLowerCase().charCodeAt(0) - 97;
  vector[index] = 1;
  if (person !== person.toLowerCase()) vector[index + 32] = Math.sqrt(3);
  return normalize(vector);
}

async function setup(t: TestContext, names: string[]) {
  const seen: string[] = [];
  const names_: string[] = [];
  const control = { algo: 'fake/1', fail: '', onFrame: (_name: string) => {} };
  const frames: FrameExtractor = {
    async extractAt(video, times) {
      seen.push(video.fileName);
      if (video.fileName === control.fail) throw new Error('장면 오류');
      const index = names_.push(video.fileName) - 1;
      return times.map((timeSec) => ({ timeSec, width: 1, height: 1, data: Buffer.from([index, 0, 0]) }));
    },
  };
  const engine: FaceEngine = {
    get algo() {
      return control.algo;
    },
    async prepare() {},
    async detect({ data }) {
      const name = names_[data[0]!]!;
      control.onFrame(name);
      return peopleIn(name).map((person): DetectedFace => ({
        box: { x: 0, y: 0, width: 0.5, height: 0.5 },
        score: 0.9,
        mask: person.endsWith('!') ? 0.9 : 0.1,
        embedding: embeddingOf(person),
        tile: Buffer.alloc(FACE_SHEET.tileSize ** 2 * 3, 128),
      }));
    },
  };
  const ctx = await createTestApp(t, { overrides: { frames, faces: engine } });
  const { app, deps, videosDir, makeVideo } = ctx;
  for (const [i, name] of names.entries()) makeVideo(name, { size: `${64 + i * 2}x64` });
  const send = async <T>(method: 'GET' | 'POST' | 'DELETE', url: string, payload?: object, status = 200): Promise<T> => {
    const response = await app.inject({ method, url, ...(payload && { payload }) });
    assert.equal(response.statusCode, status, response.body);
    return response.json<T>();
  };
  await send('POST', API.folders, { path: videosDir }, 201);
  const scan = async () => {
    await send('POST', API.scan);
    await deps.jobs.idle();
  };
  await scan();
  const { items } = await send<VideoListResult>('GET', API.videos);
  return {
    ...ctx,
    send,
    scan,
    control,
    id: (name: string) => items.find((item) => item.fileName === name)!.id,
    sheets: () => readdirSync(deps.paths.facesDir),
    /** 분석하고, 그동안 장면을 뽑은 영상 이름을 준다. */
    async analyze(payload: object = {}) {
      seen.length = 0;
      const { id } = await send<Job>('POST', API.analyzePeople, payload);
      await deps.jobs.idle();
      return { job: deps.jobs.list().find((job) => job.id === id)!, seen: seen.toSorted() };
    },
    people: () => send<Person[]>('GET', API.people),
    /** 인물마다 나온 영상 이름 */
    async groups() {
      const people = await send<Person[]>('GET', API.people);
      const details = await Promise.all(people.map(({ id }) => send<PersonDetail>('GET', API.person(id))));
      return details.map(({ tracks }) => tracks.map(({ video }) => video.fileName).sort()).sort((a, b) => b.length - a.length || a[0]!.localeCompare(b[0]!));
    },
    personOf: (name: string) => deps.db.prepare('SELECT person_id FROM face_tracks t JOIN videos v ON v.id = t.video_id WHERE v.file_name = ?').get(name)?.person_id as number,
    confirm: (id: number, name: string) => deps.db.prepare('UPDATE people SET confirmed = 1, name = ? WHERE id = ?').run(name, id),
  };
}

test('같은 사람이 나온 영상을 묶고 새 영상만 추가로 분석한다', async (t) => {
  const ctx = await setup(t, ['1-a.mp4', '2-a+b.mp4', '3-.mp4']);
  const first = await ctx.analyze();
  assert.equal(first.job.status, 'done', first.job.error ?? '');
  assert.match(first.job.message!, /분석 3, 실패 0, 인물 2명/);
  assert.deepEqual(await ctx.groups(), [['1-a.mp4', '2-a+b.mp4'], ['2-a+b.mp4']]);
  assert.equal(ctx.sheets().length, 2, '얼굴이 없는 영상은 시트를 만들지 않는다');

  const [person] = await ctx.people();
  assert.deepEqual([person!.name, person!.confirmed, person!.videoCount, person!.faceCount], [null, false, 2, 40]);
  const image = await ctx.app.inject({ url: API.faceSheet(person!.cover!.videoId) });
  assert.equal(image.headers['content-type'], 'image/jpeg');
  assert.equal(image.headers['cache-control'], 'no-store');

  assert.deepEqual((await ctx.analyze()).seen, [], '얼굴이 없는 영상도 다시 보지 않는다');
  ctx.makeVideo('4-b.mp4', { size: '90x64' });
  await ctx.scan();
  assert.deepEqual((await ctx.analyze()).seen, ['4-b.mp4']);
  assert.deepEqual(await ctx.groups(), [['1-a.mp4', '2-a+b.mp4'], ['2-a+b.mp4', '4-b.mp4']]);
  assert.equal((await ctx.people()).find(({ id }) => id === person!.id)?.videoCount, 2, '인물 번호를 유지한다');
});

test('원본이 바뀌면 다시 분석하고 확정한 인물은 이어 준다', async (t) => {
  const ctx = await setup(t, ['1-a.mp4', '2-b.mp4']);
  await ctx.analyze();
  const person = ctx.personOf('1-a.mp4');
  ctx.confirm(person, '가');
  const [sheet] = ctx.sheets();
  appendFileSync(join(ctx.videosDir, '1-a.mp4'), 'x');
  await ctx.scan();
  assert.equal((await ctx.send<VideoPeople>('GET', API.videoPeople(ctx.id('1-a.mp4')))).state, 'stale');
  assert.deepEqual((await ctx.analyze()).seen, ['1-a.mp4']);
  const { state, people } = await ctx.send<VideoPeople>('GET', API.videoPeople(ctx.id('1-a.mp4')));
  assert.equal(state, 'done');
  assert.deepEqual(people.map(({ person: { id, name }, faces }) => [id, name, faces.length]), [[person, '가', 20]]);
  assert.equal(ctx.sheets().length, 2, '이전 시트는 지운다');
  assert.ok(sheet);
  assert.equal((await ctx.analyze({ force: true })).seen.length, 2);
  assert.equal(ctx.personOf('1-a.mp4'), person);

  ctx.control.algo = 'fake/2';
  assert.equal((await ctx.analyze()).seen.length, 2, '계산 방식이 바뀌면 모두 다시 분석한다');
});

test('확정한 인물끼리는 합치지 않고 새 등장만 더한다', async (t) => {
  const ctx = await setup(t, ['1-a.mp4', '2-a.mp4']);
  await ctx.analyze();
  const { db } = ctx.deps;
  // 사용자가 같은 얼굴을 두 사람으로 나눈 상황
  const other = Number(db.prepare("INSERT INTO people (name, confirmed, created_at) VALUES ('나', 1, 0)").run().lastInsertRowid);
  const person = ctx.personOf('1-a.mp4');
  ctx.confirm(person, '가');
  db.prepare('UPDATE face_tracks SET person_id = ? WHERE video_id = ?').run(other, ctx.id('2-a.mp4'));
  ctx.makeVideo('3-a.mp4', { size: '90x64' });
  await ctx.scan();
  await ctx.analyze();
  assert.deepEqual([ctx.personOf('1-a.mp4'), ctx.personOf('2-a.mp4')], [person, other]);
  assert.ok([person, other].includes(ctx.personOf('3-a.mp4')));
  assert.equal((await ctx.people()).length, 2);
});

test('덜 닮은 얼굴은 묶지 않고, 함께 나온 등장은 닮아도 나눈다', async (t) => {
  const ctx = await setup(t, ['1-a.mp4', '2-A.mp4', '3-b+c.mp4']);
  await ctx.analyze();
  assert.equal((await ctx.people()).length, 4);
  assert.equal(sharedScenePairs(ctx.deps.db).length, 1);
  // 함께 나온 두 등장의 특징값을 같게 만들어도 한 사람으로 묶이지 않는다.
  ctx.deps.db.exec(`UPDATE face_tracks SET centroid = (SELECT centroid FROM face_tracks WHERE video_id = ${ctx.id('3-b+c.mp4')} LIMIT 1) WHERE video_id = ${ctx.id('3-b+c.mp4')}`);
  await assignPeople(ctx.deps.db, 'fake/1', readSpace(ctx.deps.db, 'fake/1'), new AbortController().signal);
  assert.equal((await ctx.people()).length, 4);
});

test('마스크를 쓴 등장은 자동으로 묶지 않고 다시 묶어도 번호를 유지한다', async (t) => {
  const ctx = await setup(t, ['1-a!.mp4', '2-a!.mp4', '3-a.mp4', '4-a.mp4']);
  await ctx.analyze();
  const groups = [['3-a.mp4', '4-a.mp4'], ['1-a!.mp4'], ['2-a!.mp4']];
  assert.deepEqual(await ctx.groups(), groups);
  const ids = ['1-a!.mp4', '2-a!.mp4', '3-a.mp4'].map(ctx.personOf);
  await ctx.analyze();
  assert.deepEqual(['1-a!.mp4', '2-a!.mp4', '3-a.mp4'].map(ctx.personOf), ids);

  // 사용자가 마스크를 쓴 등장에 이름을 지어도 다른 등장을 끌어오지 않고, 직접 합친 것은 유지한다.
  ctx.confirm(ids[0]!, '가');
  ctx.deps.db.prepare('UPDATE face_tracks SET person_id = ? WHERE video_id = ?').run(ids[0]!, ctx.id('2-a!.mp4'));
  await ctx.analyze();
  assert.deepEqual(await ctx.groups(), [['1-a!.mp4', '2-a!.mp4'], ['3-a.mp4', '4-a.mp4']]);
  assert.equal(ctx.personOf('2-a!.mp4'), ids[0]);
});

test('마스크를 벗은 얼굴이 충분하면 그 얼굴만으로 등장을 대표한다', () => {
  const face = (index: number, mask: number) => ({ embedding: Float32Array.from([0, 1], (i) => Number(i === index)), mask });
  const bare = Array.from({ length: 10 }, () => face(0, 0.1));
  const masked = Array.from({ length: 30 }, () => face(1, 0.9));
  assert.deepEqual(summarize([...bare, ...masked]), { centroid: Float32Array.from([1, 0]), masked: false, faceCount: 10 });
  assert.deepEqual(summarize([...bare.slice(1), ...masked]), { centroid: Float32Array.from([0, 1]), masked: true, faceCount: 30 });
});

test('실패한 영상은 건너뛰고, 취소하면 끝난 영상까지 남겨 이어서 한다', async (t) => {
  const ctx = await setup(t, ['1-a.mp4', '2-a.mp4', '3-a.mp4']);
  ctx.control.fail = '1-a.mp4';
  ctx.control.onFrame = (name) => {
    if (name === '3-a.mp4') for (const job of ctx.deps.jobs.list()) ctx.deps.jobs.cancel(job.id);
  };
  assert.equal((await ctx.analyze()).job.status, 'cancelled');
  ctx.control.onFrame = () => {};
  const { job, seen } = await ctx.analyze();
  assert.deepEqual(seen, ['1-a.mp4', '3-a.mp4']);
  assert.match(job.message!, /분석 1, 실패 1, 인물 1명 \(1-a\.mp4: 장면 오류\)/);
  assert.deepEqual(await ctx.groups(), [['2-a.mp4', '3-a.mp4']]);
});

test('제외한 영상은 얼굴 데이터를 지우고 다시 분석하지 않는다', async (t) => {
  const ctx = await setup(t, ['1-a.mp4', '2-b.mp4']);
  await ctx.analyze();
  const id = ctx.id('1-a.mp4');
  assert.deepEqual(await ctx.send('POST', API.peopleExclusions, { videoIds: [id, 9999], excluded: true }), { changed: 1 });
  assert.deepEqual(await ctx.groups(), [['2-b.mp4']]);
  assert.equal(ctx.sheets().length, 1);
  assert.deepEqual(await ctx.send('GET', API.videoPeople(id)), { state: 'excluded', people: [] });
  assert.deepEqual((await ctx.analyze({ force: true })).seen, ['2-b.mp4']);
  assert.deepEqual((await ctx.analyze({ videoIds: [id] })).seen, []);
  await ctx.send('POST', API.peopleExclusions, { videoIds: [id], excluded: false });
  assert.deepEqual((await ctx.analyze()).seen, ['1-a.mp4']);

  // 분석하는 중에 제외해도 저장하지 않는다.
  ctx.control.onFrame = () => void ctx.deps.db.prepare('INSERT OR IGNORE INTO face_excluded_videos VALUES (?)').run(id);
  await ctx.analyze({ videoIds: [id], force: true });
  await ctx.send('POST', API.peopleExclusions, { videoIds: [id], excluded: true });
  assert.equal(ctx.sheets().length, 1);
});

test('그룹의 영상만 분석할 수 있다', async (t) => {
  const ctx = await setup(t, ['1-a.mp4', '2-b.mp4']);
  const { id } = await ctx.send<{ id: number }>('POST', API.groups, { name: '시험' }, 201);
  await ctx.send('POST', API.groupVideos(id), { videoIds: [ctx.id('2-b.mp4')], included: true });
  assert.deepEqual((await ctx.analyze({ groupId: id })).seen, ['2-b.mp4']);
});

test('영상 기록을 지우면 얼굴과 인물, 시트도 지운다', async (t) => {
  const ctx = await setup(t, ['1-a.mp4']);
  await ctx.analyze();
  const [folder] = await ctx.send<{ id: number }[]>('GET', API.folders);
  await ctx.send('DELETE', API.folder(folder!.id));
  assert.deepEqual(await ctx.people(), []);
  assert.deepEqual(ctx.sheets(), []);
  assert.equal(ctx.deps.db.prepare('SELECT (SELECT COUNT(*) FROM faces) + (SELECT COUNT(*) FROM people) AS n').get()!.n, 0);
});

test('전체 삭제는 얼굴 데이터만 지우고 제외 목록은 남긴다', async (t) => {
  const ctx = await setup(t, ['1-a.mp4', '2-b.mp4']);
  await ctx.analyze();
  ctx.confirm(ctx.personOf('1-a.mp4'), '지워질이름');
  await ctx.send('POST', API.peopleExclusions, { videoIds: [ctx.id('2-b.mp4')], excluded: true });
  ctx.control.onFrame = () => {
    ctx.control.onFrame = () => {};
    blocked = ctx.app.inject({ method: 'DELETE', url: API.peopleData }).then(({ statusCode }) => statusCode);
  };
  let blocked: Promise<number> | undefined;
  await ctx.analyze({ force: true });
  assert.equal(await blocked, 409);

  await ctx.send('DELETE', API.peopleData);
  assert.deepEqual([await ctx.people(), ctx.sheets()], [[], []]);
  const { dbFile } = ctx.deps.paths;
  for (const file of [dbFile, `${dbFile}-wal`]) assert.ok(!readFileSync(file).includes('지워질이름'), 'DB 파일에도 남지 않는다');
  assert.equal((await ctx.send<VideoListResult>('GET', API.videos)).total, 2);
  assert.deepEqual((await ctx.analyze()).seen, ['1-a.mp4']);
});

test('사라진 시트는 다시 만들고, 없는 인물과 영상은 404다', async (t) => {
  const ctx = await setup(t, ['1-a.mp4']);
  await ctx.analyze();
  rmSync(join(ctx.deps.paths.facesDir, ctx.sheets()[0]!));
  assert.equal((await ctx.app.inject({ url: API.faceSheet(ctx.id('1-a.mp4')) })).statusCode, 404);
  assert.deepEqual((await ctx.analyze()).seen, ['1-a.mp4']);
  for (const url of [API.person(999), API.videoPeople(999), API.faceSheet(999)]) assert.equal((await ctx.app.inject({ url })).statusCode, 404);
});

/** 영상마다 두 사람이 번갈아 나오고, 모든 얼굴에 큰 공통 성분이 있는 기록을 직접 넣는다. */
function insertBiased(db: DatabaseSync, videoIds: readonly number[], peopleOf: (index: number) => [number, number]) {
  const face = db.prepare("INSERT INTO faces (video_id, time_sec, box, score, tile, embedding) VALUES (?, ?, '{}', 0.9, ?, ?)");
  for (const [index, video] of videoIds.entries()) {
    db.prepare("INSERT INTO face_scans VALUES (?, 'fake/1', 'x.jpg', 0, 0, 0)").run(video);
    for (let i = 0; i < 24; i++) {
      const vector = new Array<number>(64).fill(0);
      vector[63] = 1.5;
      vector[peopleOf(index)[i % 2]!] = 1;
      face.run(video, i, i, toBlob(normalize(vector)));
    }
  }
}

test('영상이 충분하면 공통 성분을 빼고 등장과 인물을 다시 묶는다', async (t) => {
  const ctx = await setup(t, ['1-a.mp4']);
  const { db } = ctx.deps;
  const columns = (db.prepare("SELECT name FROM pragma_table_info('videos') WHERE name NOT IN ('id', 'path')").all() as { name: string }[]).map(({ name }) => name).join();
  const copy = db.prepare(`INSERT INTO videos (path, ${columns}) SELECT path || ?, ${columns} FROM videos WHERE id = ?`);
  const ids = [ctx.id('1-a.mp4'), ...Array.from({ length: MIN_CENTER_VIDEOS - 1 }, (_, i) => Number(copy.run(String(i), ctx.id('1-a.mp4')).lastInsertRowid))];
  // 영상 두 개마다 새로운 두 사람
  const pair = (index: number): [number, number] => [Math.floor(index / 2) * 2, Math.floor(index / 2) * 2 + 1];
  insertBiased(db, ids.slice(1), pair);
  const { signal } = new AbortController();
  const run = async () => {
    const space = readSpace(db, 'fake/1');
    await rebuildTracks(db, 'fake/1', space, signal);
    await assignPeople(db, 'fake/1', space, signal);
    return db.prepare('SELECT id, video_id AS video, person_id AS person FROM face_tracks ORDER BY id').all() as { id: number; video: number; person: number }[];
  };
  assert.equal(new Set((await run()).map(({ person }) => person)).size, 1, '영상이 모자라면 그대로 비교해 공통 성분 때문에 모두 한 사람이 된다');

  insertBiased(db, ids.slice(0, 1), () => [60, 61]);
  const { project } = readSpace(db, 'fake/1');
  const [a, b] = db.prepare('SELECT embedding FROM faces WHERE video_id = ? ORDER BY time_sec LIMIT 2').all(ids[1]!).map((row) => fromBlob(row.embedding));
  assert.ok(dot(a!, b!) > 0.6 && dot(project(a!, false), project(b!, false)) < 0.3);
  const tracks = await run();
  assert.equal(tracks.length, MIN_CENTER_VIDEOS * 2, '영상마다 두 등장으로 나뉜다');
  const videosOf = [...Map.groupBy(tracks, ({ person }) => person).values()].map((list) => list.map(({ video }) => ids.indexOf(video)));
  assert.equal(videosOf.length, 52);
  assert.ok(videosOf.filter((list) => list.length === 2).every(([x, y]) => pair(x! - 1)[0] === pair(y! - 1)[0]));
  assert.deepEqual(await run(), tracks, '다시 묶어도 번호가 그대로다');

  // 확정한 인물이 나온 영상의 등장은 바꾸지 않는다.
  ctx.confirm(tracks[0]!.person, '가');
  db.prepare('UPDATE faces SET track_id = NULL WHERE id = (SELECT MIN(id) FROM faces WHERE track_id = ?)').run(tracks[0]!.id);
  const before = db.prepare('SELECT id, track_id FROM faces ORDER BY id').all();
  await run();
  assert.deepEqual(db.prepare('SELECT id, track_id FROM faces ORDER BY id').all(), before);
});
