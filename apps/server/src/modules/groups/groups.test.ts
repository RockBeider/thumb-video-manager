import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { API, type DuplicateListResult, type FolderNode, type Group, type VideoGroup, type VideoListResult } from '@tvm/shared';
import { openDb } from '../../core/db.ts';
import { createTestApp } from '../../core/testing.ts';

const ROOT = 'X:\\v';

/** 실제 파일 없이 기록만 만든다. id는 1부터 순서대로 붙는다. */
async function setup(t: TestContext, files: string[] = ['a.mp4', 'trip\\b.mp4', 'trip\\2024\\c.mp4', 'trip2\\d.mp4']) {
  const { app, deps } = await createTestApp(t);
  const { db } = deps;
  db.prepare('INSERT INTO folders VALUES (1, ?, 0, NULL)').run(ROOT);
  const add = (file: string) =>
    db.prepare('INSERT INTO videos (folder_id, path, file_name, size_bytes, mtime_ms, added_at) VALUES (1, ?, ?, 1, 0, 0)').run(`${ROOT}\\${file}`, file.split('\\').at(-1)!);
  files.forEach(add);

  const call = async <T>(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object, status = 200): Promise<T> => {
    const response = await app.inject({ method, url, ...(payload && { payload }) });
    assert.equal(response.statusCode, status, response.body);
    return response.json<T>();
  };
  return {
    db,
    add,
    call,
    create: (name: string) => call<Group>('POST', API.groups, { name }, 201),
    folder: (id: number, path: string, included = true, status = 200) => call<Group>('POST', API.groupFolders(id), { path, included }, status),
    videos: async (id: number, videoIds: number[], included = true) =>
      (await call<{ changed: number }>('POST', API.groupVideos(id), { videoIds, included })).changed,
    ids: async (query: string) => (await call<VideoListResult>('GET', `${API.videos}?${query}`)).items.map((v) => v.id).sort(),
    group: async (id: number) => (await call<Group[]>('GET', API.groups)).find((g) => g.id === id),
    states: async (videoId: number) =>
      Object.fromEntries((await call<VideoGroup[]>('GET', API.videoGroups(videoId))).map((g) => [g.name, g.state])),
  };
}

test('그룹을 만들고 이름을 바꾸고 지워도 영상은 남는다', async (t) => {
  const { create, call, videos, ids } = await setup(t);
  const { id, name } = await create('  여행   사진 ');
  assert.equal(name, '여행 사진');
  await call('POST', API.groups, { name: '여행 사진' }, 409);
  await call('POST', API.groups, { name: '   ' }, 400);
  await call('POST', API.groups, { name: 'x'.repeat(51) }, 400);
  const other = await create('Work');
  await call('PATCH', API.group(id), { name: 'work' }, 409);
  assert.equal((await call<Group>('PATCH', API.group(other.id), { name: 'WORK' })).name, 'WORK', '자기 이름의 대소문자는 바꿀 수 있다');

  await videos(id, [1]);
  await call('DELETE', API.group(id));
  assert.deepEqual(await ids('groupId=none'), [1, 2, 3, 4]);
  assert.deepEqual(await ids(`groupId=${id}`), []);
});

test('폴더를 지정하면 하위 폴더와 나중에 추가된 영상까지 포함하고, 이름이 비슷한 폴더는 포함하지 않는다', async (t) => {
  const { create, folder, ids, add, group } = await setup(t);
  const { id } = await create('여행');
  await folder(id, `${ROOT}\\TRIP\\`);
  assert.deepEqual(await ids(`groupId=${id}`), [2, 3]);
  assert.deepEqual(await ids('groupId=none'), [1, 4]);
  add('trip\\new\\e.mp4');
  assert.deepEqual(await ids(`groupId=${id}`), [2, 3, 5]);
  assert.equal((await group(id))!.videoCount, 3);
});

test('겹치는 폴더는 상위 폴더 하나로 합치고, 등록하지 않은 위치는 거부한다', async (t) => {
  const { create, folder } = await setup(t);
  const { id } = await create('여행');
  await folder(id, `${ROOT}\\trip\\2024`);
  assert.deepEqual((await folder(id, `${ROOT}\\trip`)).folders, [`${ROOT}\\trip`]);
  assert.deepEqual((await folder(id, `${ROOT}\\trip\\2024`)).folders, [`${ROOT}\\trip`]);
  await folder(id, 'X:\\other', true, 400);
  await folder(id, 'X:\\', true, 400);
  await folder(id, 'trip', true, 400);
  assert.deepEqual((await folder(id, ROOT)).folders, [ROOT]);
});

test('드라이브 전체를 등록한 폴더도 지정할 수 있다', async (t) => {
  const { db, create, folder, ids } = await setup(t);
  db.prepare("UPDATE folders SET path = 'X:\\'").run();
  const { id } = await create('전체');
  assert.deepEqual((await folder(id, 'X:\\')).folders, ['X:\\']);
  assert.deepEqual(await ids(`groupId=${id}`), [1, 2, 3, 4]);
});

test('폴더로 들어온 영상을 빼면 그 영상만 제외되고, 다시 넣으면 풀린다', async (t) => {
  const { create, folder, videos, ids, states, group } = await setup(t);
  const { id } = await create('여행');
  await folder(id, `${ROOT}\\trip`);
  assert.equal(await videos(id, [1, 2], false), 1, '원래 속하지 않은 영상은 세지 않는다');
  assert.deepEqual(await ids(`groupId=${id}`), [3]);
  assert.deepEqual(await ids(`excludedFrom=${id}`), [2]);
  assert.deepEqual([await states(1), await states(2), await states(3)], [{ 여행: 'none' }, { 여행: 'excluded' }, { 여행: 'folder' }]);
  assert.deepEqual([(await group(id))!.videoCount, (await group(id))!.excludedCount], [1, 1]);

  assert.equal(await videos(id, [2, 3]), 1);
  assert.deepEqual(await states(2), { 여행: 'folder' });
});

test('폴더 지정을 풀면 제외 기록은 사라지고 직접 지정한 영상은 남는다', async (t) => {
  const { create, folder, videos, ids } = await setup(t);
  const { id } = await create('여행');
  await videos(id, [3]);
  await folder(id, `${ROOT}\\trip`);
  await videos(id, [2], false);
  await folder(id, `${ROOT}\\trip`, false);
  assert.deepEqual(await ids(`groupId=${id}`), [3]);
  await folder(id, `${ROOT}\\trip`);
  assert.deepEqual(await ids(`groupId=${id}`), [2, 3]);
});

test('직접 지정한 영상은 경로가 바뀌어도 그룹에 남고, 없는 영상 번호는 건너뛴다', async (t) => {
  const { db, create, videos, ids, states } = await setup(t);
  const a = await create('A');
  const b = await create('B');
  assert.equal(await videos(a.id, [1, 1, 99]), 1);
  assert.equal(await videos(b.id, [1]), 1);
  assert.equal(await videos(a.id, [1]), 0);
  db.prepare("UPDATE videos SET path = 'X:\\v\\moved\\a.mp4' WHERE id = 1").run();
  assert.deepEqual(await ids(`groupId=${a.id}`), [1]);
  assert.deepEqual(await states(1), { A: 'video', B: 'video' });
  assert.equal(await videos(a.id, [1], false), 1);
  assert.deepEqual(await states(1), { A: 'none', B: 'video' });
});

test('그룹 조건은 다른 조건과 함께 쓰고 잘못된 값은 거부한다', async (t) => {
  const { create, videos, ids, call } = await setup(t);
  const { id } = await create('A');
  await videos(id, [1, 2]);
  assert.deepEqual(await ids(`groupId=${id}&search=b&folderId=1`), [2]);
  await call('GET', `${API.videos}?groupId=x`, undefined, 400);
});

test('폴더 목록은 영상이 있는 하위 폴더를 순서대로 준다', async (t) => {
  const { db, call } = await setup(t, ['z\\1.mp4', 'a b\\1.mp4', 'a\\deep\\only\\1.mp4', 'gone\\1.mp4', '1.mp4']);
  db.prepare("UPDATE videos SET status = 'missing' WHERE path LIKE '%gone%'").run();
  const tree = await call<FolderNode[]>('GET', API.folderTree);
  assert.deepEqual(tree.map((n) => [n.name, n.depth, n.videoCount]), [[ROOT, 0, 4], ['a', 1, 1], ['deep', 2, 1], ['only', 3, 1], ['a b', 1, 1], ['z', 1, 1]]);
});

test('중복 묶음은 그룹의 영상이 하나라도 있으면 나머지 영상과 함께 준다', async (t) => {
  const { db, create, videos, call } = await setup(t);
  db.exec(`
    INSERT INTO duplicate_groups VALUES (1, 'exact', 0), (2, 'similar', 0);
    INSERT INTO duplicate_members VALUES (1, 1, 1, 1), (1, 2, 1, 0), (2, 3, 1, 1), (2, 4, 0.9, 0);`);
  const { id } = await create('A');
  await videos(id, [2, 3, 4]);
  const list = async (query: string) =>
    (await call<DuplicateListResult>('GET', `${API.duplicates}?${query}`)).groups.map((g) => [g.id, g.members.map((m) => [m.video.id, m.inGroup])]);
  assert.deepEqual(await list(`groupId=${id}&kind=exact`), [[1, [[1, false], [2, true]]]]);
  assert.deepEqual((await list(`groupId=${id}`)).length, 2);
  assert.deepEqual(await list('groupId=none'), [[1, [[1, true], [2, false]]]]);
  assert.deepEqual(await list('kind=similar'), [[2, [[3, undefined], [4, undefined]]]]);
});

test('이전 버전 DB는 백업한 뒤 바꾸고 기존 기록을 유지한다', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'tvm-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'library.sqlite');
  openDb(file).close();
  assert.ok(!existsSync(`${file}.v1.bak`), '새 DB는 백업하지 않는다');

  const old = new DatabaseSync(file);
  old.exec('DROP TABLE video_people; DROP TABLE people_distinct; DROP TABLE face_excluded_videos; DROP TABLE face_scans; DROP TABLE faces; DROP TABLE face_tracks; DROP TABLE people;');
  old.exec("DROP TABLE group_videos; DROP TABLE group_folders; DROP TABLE video_groups; PRAGMA user_version = 1; INSERT INTO folders VALUES (1, 'X:\\v', 0, NULL);");
  old.close();
  const db = openDb(file);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM folders').get()!.n, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM video_groups').get()!.n, 0);
  db.close();

  const backup = new DatabaseSync(`${file}.v1.bak`, { readOnly: true });
  assert.equal(backup.prepare('PRAGMA user_version').get()!.user_version, 1);
  assert.equal(backup.prepare('SELECT COUNT(*) AS n FROM folders').get()!.n, 1);
  backup.close();
});
