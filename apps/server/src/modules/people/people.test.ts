import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import sharp from 'sharp';
import { API, FACE_SHEET, type ImagePeopleResult, type Job, type Person, type PersonDetail, type SuggestionListResult, type SystemStatus, type VideoListResult, type VideoPeople } from '@tvm/shared';
import type { DetectedFace, FaceEngine, FrameExtractor } from '../../core/contracts.ts';
import { openDb } from '../../core/db.ts';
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

async function setup(t: TestContext, names: string[], autoAnalyze = false) {
  const seen: string[] = [];
  const names_: string[] = [];
  const control = { algo: 'fake/1', fail: '', prepared: 0, onFrame: (_name: string) => {}, onExtract: (_name: string) => {} };
  const frames: FrameExtractor = {
    async extractAt(video, times) {
      seen.push(video.fileName);
      control.onExtract(video.fileName);
      if (video.fileName === control.fail) throw new Error('장면 오류');
      const index = names_.push(video.fileName) - 1;
      return times.map((timeSec) => ({ timeSec, width: 1, height: 1, data: Buffer.from([index, 0, 0]) }));
    },
  };
  const engine: FaceEngine = {
    get algo() {
      return control.algo;
    },
    async prepare() {
      control.prepared++;
    },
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
  deps.settings.update({ autoAnalyzePeople: autoAnalyze });
  for (const [i, name] of names.entries()) makeVideo(name, { size: `${64 + i * 2}x64` });
  const send = async <T>(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object, status = 200): Promise<T> => {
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
    /** 영상 이름처럼 적은 사람들이 나온 이미지로 인물을 찾는다. */
    async searchPeople(name: string) {
      const index = names_.push(name) - 1;
      const payload = await sharp({ create: { width: 4, height: 4, channels: 3, background: { r: index, g: 0, b: 0 } } }).png().toBuffer();
      const response = await app.inject({ method: 'POST', url: API.searchPeople, payload, headers: { 'content-type': 'image/png' } });
      assert.equal(response.statusCode, 200, response.body);
      assert.equal(response.headers['cache-control'], 'no-store');
      return response.json<ImagePeopleResult>();
    },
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
  assert.deepEqual(summarize(bare.slice(5)), { centroid: Float32Array.from([1, 0]), masked: false, faceCount: 5 }, '얼굴을 빼서 적어져도 마스크를 쓴 것은 아니다');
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

test('버전 4 DB를 백업하고 기존 인물과 영상에 직접 지정을 추가할 수 있다', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'tvm-people-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'library.sqlite');
  const old = openDb(file);
  old.exec(`
    DROP TABLE video_people;
    ALTER TABLE face_scans DROP COLUMN tile_size;
    PRAGMA user_version = 4;
    INSERT INTO folders VALUES (1, 'videos', 0, NULL);
    INSERT INTO videos (folder_id, path, file_name, size_bytes, mtime_ms, added_at) VALUES (1, 'videos/a.mp4', 'a.mp4', 1, 0, 0);
    INSERT INTO people (name, created_at) VALUES ('기존 인물', 0);
  `);
  old.close();
  const db = openDb(file);
  try {
    assert.ok(existsSync(`${file}.v4.bak`));
    db.exec('INSERT INTO video_people VALUES (1, 1)');
    assert.equal(db.prepare('SELECT name FROM people JOIN video_people ON person_id = people.id').get()!.name, '기존 인물');
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  } finally {
    db.close();
  }
});

test('미분석 영상에 인물을 만들어 지정하고 재분석, 제외, 합치기, 해제를 거친다', async (t) => {
  const ctx = await setup(t, ['1-.mp4', '2-.mp4']);
  const a = ctx.id('1-.mp4');
  const b = ctx.id('2-.mp4');
  const url = API.videoPeople(a);
  for (const body of [{}, { name: '  ' }, { name: '가'.repeat(51) }, { personId: 1, name: '나' }]) {
    await ctx.send('POST', url, body, 400);
  }
  await ctx.send('POST', url, { personId: 999 }, 404);
  await ctx.send('POST', API.videoPeople(999), { name: '없음' }, 404);
  assert.deepEqual(await ctx.people(), []);
  const person = await ctx.send<Person>('POST', url, { name: '  가   나 ' });
  assert.deepEqual([person.name, person.faceCount, person.videoCount, person.cover, person.confirmed], ['가 나', 0, 1, null, true]);
  await ctx.send('POST', url, { name: '가 나' }, 409);
  await ctx.send('POST', url, { personId: person.id });
  assert.equal((await ctx.send<VideoPeople>('GET', url)).state, 'none');
  await ctx.analyze();
  await ctx.analyze({ force: true });
  assert.deepEqual(await ctx.send('GET', url), { state: 'done', people: [{ person, manual: true, faces: [] }] });
  await ctx.send('POST', API.peopleExclusions, { videoIds: [a], excluded: true });
  const other = await ctx.send<Person>('POST', url, { name: '다' });
  assert.equal((await ctx.send<VideoPeople>('GET', url)).people.length, 2);
  await ctx.send('POST', API.videoPeople(b), { personId: other.id });
  const result = await ctx.send<Person>('POST', API.mergePeople(person.id), { personIds: [other.id] });
  assert.equal(result.videoCount, 2);
  const detail = await ctx.send<PersonDetail>('GET', API.person(person.id));
  assert.deepEqual(detail.tracks, []);
  assert.deepEqual(detail.manualVideos.map(({ id }) => id).sort(), [a, b].sort());
  assert.equal((await ctx.send<VideoListResult>('GET', `${API.videos}?personId=${person.id}&search=2-`)).total, 1);
  await ctx.send('DELETE', API.videoPerson(a, person.id));
  assert.equal((await ctx.people())[0]!.videoCount, 1);
  await ctx.send('DELETE', API.videoPerson(b, person.id));
  assert.deepEqual(await ctx.people(), []);
});

test('자동 등장은 직접 지정과 한 번만 세고 마지막 얼굴을 옮기거나 빼도 직접 지정은 남는다', async (t) => {
  const ctx = await setup(t, ['1-a.mp4', '2-b.mp4']);
  await ctx.analyze();
  const a = ctx.personOf('1-a.mp4');
  const b = ctx.personOf('2-b.mp4');
  const video = ctx.id('1-a.mp4');
  const url = API.videoPeople(video);
  const tagged = await ctx.send<Person>('POST', url, { personId: a });
  assert.equal(tagged.videoCount, 1);
  const entry = (await ctx.send<VideoPeople>('GET', url)).people[0]!;
  assert.ok(entry.manual && entry.faces.length);
  await ctx.send('DELETE', API.videoPerson(video, a));
  assert.equal((await ctx.send<VideoPeople>('GET', url)).people[0]!.manual, false);
  await ctx.send('POST', url, { personId: a });
  const trackIds = (await ctx.send<PersonDetail>('GET', API.person(a))).tracks.map(({ id }) => id);
  await ctx.send('POST', API.moveTracks(a), { trackIds, targetId: b });
  assert.equal((await ctx.send<PersonDetail>('GET', API.person(a))).faceCount, 0);
  await ctx.send('POST', API.videoPeople(ctx.id('2-b.mp4')), { personId: b });
  const faces = (await ctx.send<PersonDetail>('GET', API.person(b))).tracks.flatMap((track) => track.faces);
  await ctx.send('POST', API.excludeFaces, { faceIds: faces.map(({ id }) => id), excluded: true });
  assert.deepEqual((await ctx.people()).map(({ videoCount, faceCount }) => [videoCount, faceCount]), [[1, 0], [1, 0]]);
});

test('영상 기록을 지우면 얼굴과 인물, 시트도 지운다', async (t) => {
  const ctx = await setup(t, ['1-a.mp4']);
  await ctx.analyze();
  await ctx.send('POST', API.videoPeople(ctx.id('1-a.mp4')), { name: '직접 지정' });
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
  await ctx.send('POST', API.videoPeople(ctx.id('2-b.mp4')), { name: '직접 지정' });
  await ctx.send('POST', API.peopleExclusions, { videoIds: [ctx.id('2-b.mp4')], excluded: true });
  ctx.control.onFrame = () => {
    ctx.control.onFrame = () => {};
    blocked = ctx.app.inject({ method: 'DELETE', url: API.peopleData }).then(({ statusCode }) => statusCode);
  };
  let blocked: Promise<number> | undefined;
  await ctx.analyze({ force: true });
  assert.equal(await blocked, 409);

  const { dbFile } = ctx.deps.paths;
  assert.ok((await ctx.send<SystemStatus>('GET', API.status)).faceBytes > 0);
  for (const version of [2, 3]) writeFileSync(`${dbFile}.v${version}.bak`, '이전 DB');
  await ctx.send('DELETE', API.peopleData);
  assert.deepEqual([2, 3].map((version) => existsSync(`${dbFile}.v${version}.bak`)), [true, false], '얼굴이 든 백업만 지운다');
  assert.equal((await ctx.send<SystemStatus>('GET', API.status)).faceBytes, 0);
  assert.equal((await ctx.send<SystemStatus>('GET', API.status)).manualTagCount, 0);
  assert.deepEqual([await ctx.people(), ctx.sheets()], [[], []]);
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

test('이전 크기의 얼굴 이미지는 고친 내용을 그대로 두고 이미지만 다시 캡처한다', async (t) => {
  const ctx = await setup(t, ['1-a.mp4', '2-a.mp4', '3-b.mp4']);
  await ctx.analyze();
  const { db } = ctx.deps;
  const person = ctx.personOf('1-a.mp4');
  const detail = await ctx.send<PersonDetail>('GET', API.person(person));
  const [excluded, cover] = detail.tracks[0]!.faces;
  await ctx.send('POST', API.excludeFaces, { faceIds: [excluded!.id], excluded: true });
  await ctx.send('PATCH', API.person(person), { name: '가', coverFaceId: cover!.id });

  // 96px로 저장하던 때의 시트처럼 만든다.
  const size = async (name: string) => (await sharp(join(ctx.deps.paths.facesDir, sheetOf(name))).metadata()).width;
  const sheetOf = (name: string) => db.prepare('SELECT sheet_file FROM face_scans WHERE video_id = ?').get(ctx.id(name))!.sheet_file as string;
  for (const name of ['1-a.mp4', '2-a.mp4', '3-b.mp4']) {
    const file = join(ctx.deps.paths.facesDir, sheetOf(name));
    writeFileSync(file, await sharp({ create: { width: 20 * 96, height: 96, channels: 3, background: '#f00' } }).jpeg().toBuffer());
  }
  db.exec('UPDATE face_scans SET tile_size = 96, scanned_at = 1');
  const rows = () => ['faces', 'face_tracks', 'people'].map((table) => db.prepare(`SELECT * FROM ${table} ORDER BY id`).all());
  const before = rows();
  const old = (await ctx.people()).find(({ id }) => id === person)!.cover!;
  assert.deepEqual([old.id, old.tileSize], [cover!.id, 96], '다시 캡처하기 전에는 이전 이미지를 보여준다');
  const tile = async (index: number) => ctx.app.inject({ url: `${API.faceSheet(ctx.id('1-a.mp4'))}?tile=${index}` });
  assert.equal((await sharp((await tile(old.tile)).rawPayload).metadata()).width, 96);
  assert.equal((await tile(20)).statusCode, 404);

  ctx.control.fail = '2-a.mp4';
  const failedSheet = sheetOf('2-a.mp4');
  const stale = sheetOf('1-a.mp4');
  ctx.control.prepared = 0;
  const { job } = await ctx.analyze();
  assert.match(job.message!, /분석 0, 얼굴 이미지 다시 캡처 2, 실패 1, 인물 2명 \(2-a\.mp4: 장면 오류\)/);
  assert.equal(ctx.control.prepared, 0, '얼굴을 찾지 않으므로 모델을 준비하지 않는다');
  assert.deepEqual(rows(), before, '얼굴 번호, 뺀 얼굴, 대표 얼굴, 이름이 그대로다');
  assert.equal(await size('1-a.mp4'), 20 * FACE_SHEET.tileSize);
  assert.ok(!ctx.sheets().includes(stale), '이전 시트는 지운다');
  assert.equal(sheetOf('2-a.mp4'), failedSheet, '실패한 영상은 이전 시트를 유지한다');
  assert.equal(await size('2-a.mp4'), 20 * 96);
  const fresh = (await ctx.people()).find(({ id }) => id === person)!.cover!;
  assert.deepEqual([fresh.id, fresh.tileSize], [cover!.id, FACE_SHEET.tileSize]);
  assert.ok(fresh.sheetVersion > old.sheetVersion);
  assert.equal((await sharp((await tile(fresh.tile)).rawPayload).metadata()).width, FACE_SHEET.tileSize);

  ctx.control.fail = '';
  assert.deepEqual((await ctx.analyze()).seen, ['2-a.mp4'], '남은 영상만 이어서 한다');
  assert.deepEqual((await ctx.analyze()).seen, []);
  assert.equal(ctx.sheets().length, 3);

  // 파일만 사라진 시트도 고친 내용을 지키며 다시 만들고, 원본이 바뀌면 새로 분석한다.
  rmSync(join(ctx.deps.paths.facesDir, sheetOf('1-a.mp4')));
  assert.match((await ctx.analyze()).job.message!, /다시 캡처 1/);
  assert.deepEqual(rows(), before);
  db.exec('UPDATE face_scans SET tile_size = 96');
  appendFileSync(join(ctx.videosDir, '3-b.mp4'), 'x');
  await ctx.scan();
  assert.match((await ctx.analyze()).job.message!, /분석 1, 얼굴 이미지 다시 캡처 2, 실패 0/);
});

test('다시 캡처를 취소하면 끝난 영상까지 남기고, 그사이 제외한 영상은 저장하지 않는다', async (t) => {
  const ctx = await setup(t, ['1-a.mp4', '2-a.mp4', '3-a.mp4']);
  await ctx.analyze();
  const { db, jobs } = ctx.deps;
  db.exec('UPDATE face_scans SET tile_size = 96');
  const left = () => db.prepare('SELECT COUNT(*) AS n FROM face_scans WHERE tile_size = 96').get()!.n;
  ctx.control.onExtract = (name) => {
    if (name === '3-a.mp4') for (const job of jobs.list()) if (job.status === 'running') jobs.cancel(job.id);
  };
  assert.equal((await ctx.analyze()).job.status, 'cancelled');
  assert.ok(Number(left()) >= 1);
  assert.equal(ctx.sheets().length, 3);

  ctx.control.onExtract = (name) => {
    if (name === '3-a.mp4') db.prepare('DELETE FROM face_scans WHERE video_id = ?').run(ctx.id(name));
  };
  assert.equal((await ctx.analyze()).job.status, 'done');
  assert.equal(left(), 0);
  assert.equal(db.prepare('SELECT 1 FROM face_scans WHERE video_id = ?').get(ctx.id('3-a.mp4')), undefined);
});

test('버전 5 DB의 얼굴 시트는 한 칸이 96px인 것으로 기록한다', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'tvm-people-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'library.sqlite');
  const old = openDb(file);
  old.exec(`
    ALTER TABLE face_scans DROP COLUMN tile_size;
    PRAGMA user_version = 5;
    INSERT INTO folders VALUES (1, 'videos', 0, NULL);
    INSERT INTO videos (folder_id, path, file_name, size_bytes, mtime_ms, added_at) VALUES (1, 'videos/a.mp4', 'a.mp4', 1, 0, 0);
    INSERT INTO face_scans VALUES (1, 'fake/1', 'x.jpg', 1, 0, 0);
  `);
  old.close();
  const db = openDb(file);
  try {
    assert.ok(existsSync(`${file}.v5.bak`));
    assert.equal(db.prepare('SELECT tile_size FROM face_scans').get()!.tile_size, 96);
  } finally {
    db.close();
  }
});

test('이름을 지으면 확정하고, 겹치는 이름과 다른 인물의 얼굴은 받지 않는다', async (t) => {
  const ctx = await setup(t, ['1-a.mp4', '2-b.mp4']);
  await ctx.analyze();
  const [a, b] = ['1-a.mp4', '2-b.mp4'].map(ctx.personOf) as [number, number];
  const patch = <T = Person>(id: number, payload: object, status = 200) => ctx.send<T>('PATCH', API.person(id), payload, status);
  const named = await patch(a, { name: '  가  나 ' });
  assert.deepEqual([named.name, named.confirmed], ['가 나', true]);
  assert.match((await patch<{ error: string }>(b, { name: '가 나' }, 409)).error, /이미 있는 이름/);
  await patch(b, { name: '가'.repeat(51) }, 400);
  await patch(b, {}, 400);
  await patch(999, { name: '다' }, 404);
  assert.equal((await patch(a, { name: ' ' })).name, null, '비우면 이름을 지운다');
  assert.equal((await patch(b, { name: '가 나' })).name, '가 나', '지운 이름은 다시 쓸 수 있다');

  const { tracks } = await ctx.send<PersonDetail>('GET', API.person(b));
  const face = tracks[0]!.faces[7]!.id;
  assert.equal((await patch(b, { coverFaceId: face })).cover?.id, face);
  await patch(a, { coverFaceId: face }, 400);
  await ctx.send('POST', API.excludeFaces, { faceIds: [face], excluded: true });
  assert.notEqual((await ctx.people()).find(({ id }) => id === b)?.cover?.id, face, '뺀 얼굴은 대표로 쓰지 않는다');
});

test('합치면 영상과 이름, 다른 사람이라고 답한 기록을 이어받고 다시 분석해도 유지한다', async (t) => {
  const ctx = await setup(t, ['1-a.mp4', '2-b.mp4', '3-c.mp4', '4-d.mp4']);
  await ctx.analyze();
  const [a, b, c, d] = ['1-a.mp4', '2-b.mp4', '3-c.mp4', '4-d.mp4'].map(ctx.personOf) as [number, number, number, number];
  await ctx.send('PATCH', API.person(b), { name: '나' });
  await ctx.send('POST', API.peopleDistinct, { a: d, b });
  await ctx.send('POST', API.peopleDistinct, { a: b, b: a });
  await ctx.send('POST', API.peopleDistinct, { a, b: a }, 400);
  await ctx.send('POST', API.peopleDistinct, { a, b: 999 }, 404);

  await ctx.send('POST', API.mergePeople(a), { personIds: [] }, 400);
  await ctx.send('POST', API.mergePeople(a), { personIds: [a] }, 400);
  await ctx.send('POST', API.mergePeople(a), { personIds: [c, 999] }, 404);
  assert.equal((await ctx.people()).length, 4, '실패하면 일부만 합치지 않는다');

  const merged = await ctx.send<Person>('POST', API.mergePeople(a), { personIds: [b, c] });
  assert.deepEqual([merged.id, merged.name, merged.videoCount, merged.confirmed], [a, '나', 3, true]);
  assert.deepEqual(ctx.deps.db.prepare('SELECT person_a AS a, person_b AS b FROM people_distinct').all().map(({ a, b }) => [a, b]), [[Math.min(a, d), Math.max(a, d)]]);
  await ctx.analyze();
  assert.deepEqual(await ctx.groups(), [['1-a.mp4', '2-b.mp4', '3-c.mp4'], ['4-d.mp4']]);
});

test('영상을 새 인물이나 다른 인물로 옮기면 다시 분석해도 되돌아가지 않는다', async (t) => {
  const ctx = await setup(t, ['1-a.mp4', '2-a.mp4', '3-a.mp4', '4-b.mp4']);
  await ctx.analyze();
  const a = ctx.personOf('1-a.mp4');
  const b = ctx.personOf('4-b.mp4');
  const trackOf = async (person: number, name: string) =>
    (await ctx.send<PersonDetail>('GET', API.person(person))).tracks.find(({ video }) => video.fileName === name)!.id;
  const move = <T = Person>(id: number, trackIds: number[], targetId: number | null, status = 200) => ctx.send<T>('POST', API.moveTracks(id), { trackIds, targetId }, status);

  const first = await trackOf(a, '1-a.mp4');
  const split = await move(a, [first], null);
  assert.ok(split.id !== a && split.confirmed);
  assert.equal((await ctx.send<SuggestionListResult>('GET', API.peopleSuggestions)).totals.bare, 0, '방금 나눈 쌍은 제안하지 않는다');
  await move(a, [first], b, 409);
  await move(a, [await trackOf(a, '2-a.mp4')], a, 400);
  await move(a, [await trackOf(a, '2-a.mp4')], 999, 404);
  await move(a, [await trackOf(a, '2-a.mp4')], b);
  const last = await trackOf(a, '3-a.mp4');
  await move(a, [last], null, 400);
  const groups = [['2-a.mp4', '4-b.mp4'], ['1-a.mp4'], ['3-a.mp4']];
  assert.deepEqual(await ctx.groups(), groups);
  await ctx.analyze({ force: true });
  assert.deepEqual(await ctx.groups(), groups);

  await ctx.send('PATCH', API.person(a), { name: '가' });
  assert.equal((await move(a, [await trackOf(a, '3-a.mp4')], split.id)).name, '가', '모두 옮기면 합친 것과 같다');
  await ctx.send('GET', API.person(a), undefined, 404);
});

test('얼굴을 빼면 대표값을 다시 구하고, 모두 빼면 등장과 인물을 지운다', async (t) => {
  const ctx = await setup(t, ['1-a.mp4', '2-b.mp4']);
  await ctx.analyze();
  const { db } = ctx.deps;
  const person = ctx.personOf('1-a.mp4');
  ctx.confirm(person, '가');
  const { tracks } = await ctx.send<PersonDetail>('GET', API.person(person));
  const [track] = tracks;
  const ids = track!.faces.map(({ id }) => id);
  const state = () => db.prepare('SELECT face_count AS count, masked, centroid FROM face_tracks WHERE id = ?').get(track!.id);
  const original = state();
  // 잘못 섞인 얼굴 하나
  db.prepare('UPDATE faces SET embedding = ? WHERE id = ?').run(toBlob(embeddingOf('b')), ids[0]!);
  const exclude = (faceIds: number[], excluded: boolean) => ctx.send<{ changed: number }>('POST', API.excludeFaces, { faceIds, excluded });
  assert.deepEqual(await exclude(ids.slice(0, 1), true), { changed: 1 });
  assert.deepEqual(await exclude(ids.slice(0, 1), true), { changed: 0 });
  assert.equal(state()!.count, ids.length - 1);
  assert.deepEqual(fromBlob(state()!.centroid), fromBlob(original!.centroid));
  await exclude(ids.slice(0, 1), false);
  assert.equal(state()!.count, ids.length);
  assert.notDeepEqual(fromBlob(state()!.centroid), fromBlob(original!.centroid));

  await exclude(ids.slice(3), true);
  assert.deepEqual([state()!.count, state()!.masked], [3, 0]);
  await ctx.analyze();
  assert.equal((await ctx.people()).find(({ id }) => id === person)?.faceCount, 3, '확정한 인물은 다시 묶어도 뺀 얼굴이 돌아오지 않는다');
  await exclude(ids, true);
  await ctx.send('GET', API.person(person), undefined, 404);
  assert.deepEqual(await ctx.groups(), [['2-b.mp4']]);
});

test('닮은 인물을 마스크 여부로 나눠 제안하고, 답한 쌍과 함께 나온 쌍은 뺀다', async (t) => {
  const ctx = await setup(t, ['1-a!.mp4', '2-a!.mp4', '3-a.mp4', '4-b.mp4', '5-c+d.mp4']);
  await ctx.analyze();
  const suggest = (query = '') => ctx.send<SuggestionListResult>('GET', `${API.peopleSuggestions}${query}`);
  const pairs = ({ items }: SuggestionListResult) => items.map(({ pair }) => pair.map(({ person }) => person.id).sort((x, y) => x - y));
  const sorted = (...names: string[]) => names.map(ctx.personOf).sort((x, y) => x - y);
  const { db } = ctx.deps;
  // 함께 나온 두 사람을 닮게 만들어도 제안하지 않는다.
  db.prepare('UPDATE face_tracks SET centroid = ? WHERE video_id = ?').run(toBlob(embeddingOf('c')), ctx.id('5-c+d.mp4'));

  const bare = await suggest();
  assert.deepEqual(bare.totals, { bare: 2, masked: 1 });
  assert.deepEqual(new Set(pairs(bare).map(String)), new Set([sorted('1-a!.mp4', '3-a.mp4'), sorted('2-a!.mp4', '3-a.mp4')].map(String)));
  const { faces, person } = bare.items[0]!.pair[0];
  assert.equal(faces.length, 6);
  assert.ok(faces.every(({ videoId }) => videoId === person.cover!.videoId) && new Set(faces.map(({ timeSec }) => timeSec)).size === 6);
  assert.equal((await suggest('?limit=1')).items.length, 1);
  await ctx.send('GET', `${API.peopleSuggestions}?kind=x`, undefined, 400);

  const masked = await suggest('?kind=masked');
  assert.deepEqual(pairs(masked), [sorted('1-a!.mp4', '2-a!.mp4')]);
  assert.ok(masked.items[0]!.pair.every(({ person }) => person.masked));
  await ctx.send('POST', API.peopleDistinct, { a: pairs(masked)[0]![0], b: pairs(masked)[0]![1] });
  assert.equal((await suggest('?kind=masked')).totals.masked, 0);

  const target = ctx.personOf('3-a.mp4');
  const merged = await ctx.send<Person>('POST', API.mergePeople(target), { personIds: [ctx.personOf('1-a!.mp4')] });
  assert.equal(merged.masked, false, '마스크를 벗은 영상이 있으면 마스크 인물이 아니다');
  assert.equal((await suggest()).totals.bare, 0, '합친 뒤에도 다른 사람이라는 답을 지킨다');
});

test('인물 필터는 다른 조건과 함께 쓸 수 있다', async (t) => {
  const ctx = await setup(t, ['1-a.mp4', '2-a+b.mp4', '3-b.mp4']);
  await ctx.analyze();
  const id = ctx.personOf('1-a.mp4');
  const names = async (query: string) => (await ctx.send<VideoListResult>('GET', `${API.videos}?sort=fileName&order=asc&${query}`)).items.map(({ fileName }) => fileName);
  assert.deepEqual(await names(`personId=${id}`), ['1-a.mp4', '2-a+b.mp4']);
  assert.deepEqual(await names(`personId=${id}&search=b`), ['2-a+b.mp4']);
  const group = await ctx.send<{ id: number }>('POST', API.groups, { name: '시험' }, 201);
  await ctx.send('POST', API.groupVideos(group.id), { videoIds: [ctx.id('1-a.mp4'), ctx.id('3-b.mp4')], included: true });
  assert.deepEqual(await names(`personId=${id}&groupId=${group.id}`), ['1-a.mp4']);
  assert.deepEqual(await names(`personId=${id}&groupId=none`), ['2-a+b.mp4']);
  assert.deepEqual(await names('personId=999'), []);
});

/** 영상마다 두 사람이 번갈아 나오고, 모든 얼굴에 큰 공통 성분이 있는 기록을 직접 넣는다. */
function insertBiased(db: DatabaseSync, videoIds: readonly number[], peopleOf: (index: number) => [number, number]) {
  const face = db.prepare("INSERT INTO faces (video_id, time_sec, box, score, tile, embedding) VALUES (?, ?, '{}', 0.9, ?, ?)");
  for (const [index, video] of videoIds.entries()) {
    db.prepare("INSERT INTO face_scans VALUES (?, 'fake/1', 'x.jpg', 0, 0, 0, 192)").run(video);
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

test('자동 분석이 켜져 있으면 스캔 뒤 새 영상과 바뀐 영상만 분석하고, 끄면 실행하지 않는다', async (t) => {
  const ctx = await setup(t, ['1-a.mp4'], true);
  assert.equal(ctx.deps.settings.get().autoAnalyzePeople, true);
  const faceJobs = () => ctx.deps.jobs.list().filter((job) => job.type === 'faces');
  assert.equal(faceJobs().length, 1);
  assert.equal(faceJobs()[0]!.status, 'done');
  assert.deepEqual(await ctx.groups(), [['1-a.mp4']]);

  // 변경 없음, 이동, 읽기 실패 파일만 있으면 자동 분석을 추가하지 않는다.
  await ctx.scan();
  assert.equal(faceJobs().length, 1);
  renameSync(join(ctx.videosDir, '1-a.mp4'), join(ctx.videosDir, '1-a-moved.mp4'));
  writeFileSync(join(ctx.videosDir, 'broken.mp4'), 'not a video');
  await ctx.scan();
  assert.equal(faceJobs().length, 1, '이동과 읽기 실패만 있으면 분석하지 않는다');

  // 제외한 영상만 변경되어도 자동 분석을 추가하지 않는다.
  const movedId = ctx.deps.db.prepare("SELECT id FROM videos WHERE file_name = '1-a-moved.mp4'").get()!.id as number;
  await ctx.send('POST', API.peopleExclusions, { videoIds: [movedId], excluded: true });
  appendFileSync(join(ctx.videosDir, '1-a-moved.mp4'), 'x');
  await ctx.scan();
  assert.equal(faceJobs().length, 1, '분석 제외된 영상만 바뀌면 분석하지 않는다');

  // 제외 해제 후 원본 변경 스캔 시 자동 재분석되고, 새 영상 추가 시 확정 인물도 유지된다.
  await ctx.send('POST', API.peopleExclusions, { videoIds: [movedId], excluded: false });
  appendFileSync(join(ctx.videosDir, '1-a-moved.mp4'), 'y');
  await ctx.scan();
  assert.equal(faceJobs().length, 2);
  const person = ctx.personOf('1-a-moved.mp4');
  ctx.confirm(person, '가');
  appendFileSync(join(ctx.videosDir, '1-a-moved.mp4'), 'z');
  await ctx.scan();
  assert.equal(faceJobs().length, 3);
  assert.equal(ctx.personOf('1-a-moved.mp4'), person);

  // 설정을 끄면 새 영상을 스캔해도 자동 분석을 추가하지 않는다.
  await ctx.send('PATCH', API.settings, { autoAnalyzePeople: false });
  ctx.makeVideo('2-b.mp4', { size: '90x64' });
  await ctx.scan();
  assert.equal(faceJobs().length, 3);
  const second = ctx.deps.db.prepare("SELECT id FROM videos WHERE file_name = '2-b.mp4'").get()!.id as number;
  assert.equal((await ctx.send<VideoPeople>('GET', API.videoPeople(second))).state, 'none');
});

test('스캔 직후 썸네일 생성을 요청하면 스캔, 생성, 인물 분석 순서로 실행된다', async (t) => {
  const ctx = await setup(t, [], true);
  const order: string[] = [];
  ctx.deps.jobs.subscribe((job) => {
    if (job.status === 'done') order.push(job.type);
  });
  ctx.makeVideo('1-a.mp4', { size: '80x64' });
  await ctx.send('POST', API.scan);
  await ctx.send('POST', API.generate, {});
  await ctx.deps.jobs.idle();
  assert.deepEqual(order, ['scan', 'generate', 'faces']);
});

test('스캔이 취소되면 인물 자동 분석을 등록하지 않는다', async (t) => {
  const ctx = await setup(t, [], true);
  ctx.makeVideo('1-a.mp4', { size: '80x64' });
  const before = ctx.deps.jobs.list().filter((job) => job.type === 'faces').length;
  const scanJob = await ctx.send<Job>('POST', API.scan);
  assert.equal(ctx.deps.jobs.cancel(scanJob.id), true);
  await ctx.deps.jobs.idle();
  const after = ctx.deps.jobs.list().filter((job) => job.type === 'faces').length;
  assert.equal(after, before);
});

test('이미지 속 얼굴마다 닮은 인물을 찾고 아무것도 저장하지 않는다', async (t) => {
  const ctx = await setup(t, ['1-a.mp4', '2-a+b.mp4', '3-c!.mp4']);
  assert.deepEqual(await ctx.searchPeople('x-a'), { faces: [{ box: { x: 0, y: 0, width: 0.5, height: 0.5 }, masked: false, matches: [] }], hasPeople: false }, '분석하기 전');
  await ctx.analyze();
  ctx.confirm(ctx.personOf('1-a.mp4'), '가');
  const snapshot = () => JSON.stringify(['faces', 'face_tracks', 'face_scans', 'people'].map((table) => ctx.deps.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()));
  const before = [snapshot(), ctx.sheets()];

  const { faces, hasPeople } = await ctx.searchPeople('x-a+b+z');
  assert.equal(hasPeople, true);
  assert.deepEqual(faces.map(({ matches }) => matches.map(({ person, likely, similarity }) => [person.id === ctx.personOf('1-a.mp4') ? '가' : person.name, likely, Math.round(similarity * 100)])), [[['가', true, 100]], [[null, true, 100]], []]);
  assert.equal(faces[0]!.matches[0]!.person.videoCount, 2);

  const masked = (await ctx.searchPeople('x-c!')).faces[0]!;
  assert.deepEqual([masked.masked, masked.matches.length, masked.matches[0]!.likely], [true, 1, false], '마스크를 쓴 얼굴은 후보로만 보여준다');
  // 0.5만큼 닮은 얼굴은 묶는 기준(0.6)보다 많이 낮다.
  assert.deepEqual((await ctx.searchPeople('x-A')).faces[0]!.matches, []);
  assert.deepEqual(await ctx.searchPeople('x-'), { faces: [], hasPeople: true });
  assert.deepEqual([snapshot(), ctx.sheets()], before);

  ctx.control.algo = 'fake/2';
  assert.equal((await ctx.searchPeople('x-a')).hasPeople, false, '다른 방식으로 분석한 얼굴과는 비교하지 않는다');
});
