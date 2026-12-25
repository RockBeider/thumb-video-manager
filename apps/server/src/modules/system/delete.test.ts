import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, renameSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { lstat, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { API, type DeleteResult, type DeleteTarget, type DuplicateListResult } from '@tvm/shared';
import { createTestApp } from '../../core/testing.ts';
import { deleteDuplicates, type Disk } from './delete.ts';

const failWith = (code: string) => Object.assign(new Error(code), { code });

async function fixture(t: TestContext) {
  const { app, deps, videosDir } = await createTestApp(t);
  const { db, paths } = deps;
  db.prepare('INSERT INTO folders VALUES(1, ?, 0, NULL)').run(videosDir);

  function add(id: number, name = `${id}.mp4`, write = true) {
    const path = join(videosDir, name);
    mkdirSync(dirname(path), { recursive: true });
    if (write) writeFileSync(path, '영상');
    const info = statSync(path);
    db.prepare('INSERT INTO videos(id,folder_id,path,file_name,size_bytes,mtime_ms,added_at) VALUES(?,1,?,?,?,?,0)')
      .run(id, path, name.split('/').at(-1)!, info.size, Math.trunc(info.mtimeMs));
    db.prepare('INSERT INTO video_assets(video_id,cover_file,sprite_file) VALUES(?,?,?)').run(id, id + '.jpg', id + '.jpg');
    for (const dir of [paths.coversDir, paths.spritesDir]) writeFileSync(join(dir, id + '.jpg'), '사진');
    return path;
  }
  function group(id: number, videoIds: number[]) {
    db.prepare("INSERT INTO duplicate_groups VALUES(?, 'exact', 0)").run(id);
    videoIds.forEach((videoId, i) => db.prepare('INSERT INTO duplicate_members VALUES(?,?,1,?)').run(id, videoId, i === 0 ? 1 : 0));
  }
  /** 화면이 보내는 것과 같은 요청 */
  const targets = (...ids: number[]): { videos: DeleteTarget[] } => ({
    videos: deps.videos.getMany(ids).map(({ id, path, sizeBytes, mtimeMs }) => ({ id, path, sizeBytes, mtimeMs })),
  });
  const removed: string[] = [];
  const disk = (overrides: Partial<Disk> = {}): Disk => ({
    info: (path) => lstat(path),
    identity: (path) => lstat(path, { bigint: true }),
    async remove(path) {
      removed.push(path);
      await unlink(path);
    },
    ...overrides,
  });
  /** 파일, 기록, 생성물이 모두 있는지 또는 모두 없는지 */
  const assertState = (id: number, path: string, kept: boolean) => {
    assert.equal(existsSync(path), kept, `파일 ${id}`);
    assertRecord(id, kept);
  };
  const assertRecord = (id: number, kept: boolean) => {
    assert.equal(Boolean(deps.videos.get(id)), kept, `기록 ${id}`);
    for (const dir of [paths.coversDir, paths.spritesDir]) assert.equal(existsSync(join(dir, id + '.jpg')), kept, `생성물 ${id}`);
  };
  const post = (payload: object) => app.inject({ method: 'POST', url: API.deleteDuplicates, payload });
  const list = async () => (await app.inject(API.duplicates)).json() as DuplicateListResult;
  return { app, deps, videosDir, add, group, targets, removed, disk, assertState, assertRecord, post, list };
}

/** 삭제 하나가 실패하고 파일과 기록이 남았는지 확인한다. */
function assertOnlyFailure(result: DeleteResult, id: number, reason: RegExp) {
  assert.deepEqual(result.deleted, []);
  assert.deepEqual(result.failed.map((item) => item.id), [id]);
  assert.match(result.failed[0]!.reason, reason);
}

test('고른 영상만 지우고 묶음을 갱신한다', async (t) => {
  const { add, group, targets, post, assertState, list } = await fixture(t);
  const paths = [add(1, 'a/같은 이름.mp4'), add(2, 'b/같은 이름.mp4'), add(3), add(4), add(5)];
  group(1, [1, 2, 3]);
  group(2, [4, 5]);
  const response = await post(targets(1, 5));
  assert.equal(response.statusCode, 200, response.body);
  assert.deepEqual(response.json(), { deleted: [1, 5], failed: [] });
  paths.forEach((path, i) => assertState(i + 1, path, i !== 0 && i !== 4));
  const { groups } = await list();
  assert.deepEqual(groups.map(({ members }) => members.map(({ video }) => video.id).sort()), [[2, 3]]);
});

test('묶음 외 영상, 묶음 전체, 화면과 다른 기록이 있으면 아무것도 지우지 않는다', async (t) => {
  const { deps, add, group, targets, post, assertState } = await fixture(t);
  const paths = [1, 2, 3, 4, 5, 6].map((id) => add(id));
  group(1, [1, 2]);
  group(2, [2, 3]);
  // 다른 영상이 사라져 하나만 남은 묶음은 화면에 나오지 않는다.
  group(3, [5, 6]);
  deps.db.exec("UPDATE videos SET status = 'missing' WHERE id = 6");
  const stale = (change: Partial<DeleteTarget>) => ({ videos: [{ ...targets(1).videos[0]!, ...change }] });
  for (const [name, body] of Object.entries({
    '묶음 외': targets(1, 4),
    '하나만 남은 묶음': targets(5),
    '사라진 영상': targets(6),
    '묶음 전체': targets(1, 2),
    '여러 묶음에 걸친 전체': targets(3, 2),
    '없는 번호': stale({ id: 999 }),
    '바뀐 경로': stale({ path: paths[2]! }),
    '바뀐 크기': stale({ sizeBytes: 1 }),
    '바뀐 시각': stale({ mtimeMs: 1 }),
  })) {
    const response = await post(body);
    assert.equal(response.statusCode, 409, `${name}: ${response.body}`);
  }
  const one = targets(1).videos[0]!;
  for (const body of [{}, [], { ids: [1] }, { videos: [] }, { videos: [null] }, { videos: [one, one] }, { videos: [{ id: 1 }] }, { videos: [{ ...one, id: '1' }] }]) {
    assert.equal((await post(body)).statusCode, 400, JSON.stringify(body));
  }
  paths.forEach((path, i) => assertState(i + 1, path, true));
});

test('바뀐 파일, 읽기 전용, 권한 오류, 사용 중인 파일은 남기고 나머지만 지운다', async (t) => {
  const { deps, add, group, targets, removed, disk, assertState, assertRecord } = await fixture(t);
  const paths = [1, 2, 3, 4, 5, 6, 7].map((id) => add(id));
  group(1, [1, 2, 3, 4, 5, 6, 7]);
  const body = targets(2, 3, 4, 5, 6, 7);
  writeFileSync(paths[1]!, '크기가 바뀐 영상');
  chmodSync(paths[2]!, 0o444);
  unlinkSync(paths[5]!);
  const result = await deleteDuplicates(deps, body, disk({
    async remove(path) {
      if (path === paths[3]) throw failWith('EPERM');
      if (path === paths[4]) throw failWith('EBUSY');
      removed.push(path);
      await unlink(path);
    },
  }));
  chmodSync(paths[2]!, 0o666);
  assert.deepEqual(result.deleted, [7]);
  assert.deepEqual(removed, [paths[6]]);
  const reasons = new Map(result.failed.map(({ id, reason }) => [id, reason]));
  assert.deepEqual([...reasons.keys()], [2, 3, 4, 5, 6]);
  assert.match(reasons.get(2)!, /크기 또는 수정 시각/);
  assert.match(reasons.get(3)!, /읽기 전용/);
  assert.match(reasons.get(4)!, /권한/);
  assert.match(reasons.get(5)!, /사용하고/);
  assert.match(reasons.get(6)!, /찾을 수 없습니다/);
  for (const id of [1, 2, 3, 4, 5]) assertState(id, paths[id - 1]!, true);
  assertRecord(6, true);
  assertState(7, paths[6]!, false);
});

test('드라이브 연결이 끊기면 삭제한 것으로 처리하지 않는다', async (t) => {
  const { deps, add, group, targets, disk, assertState } = await fixture(t);
  const paths = [add(1), add(2)];
  group(1, [1, 2]);
  // 연결이 끊긴 드라이브는 파일이 없다고 답하기도 한다.
  for (const code of ['ENOENT', 'UNKNOWN']) {
    const before = await deleteDuplicates(deps, targets(2), disk({ identity: async () => { throw failWith(code); } }));
    assertOnlyFailure(before, 2, /연결을 확인/);

    let connected = true;
    const during = await deleteDuplicates(deps, targets(2), disk({
      async info(path) {
        if (!connected) throw failWith(code);
        return lstat(path);
      },
      async remove() { connected = false; },
    }));
    assertOnlyFailure(during, 2, /삭제 여부를 확인할 수 없습니다/);

    const thrown = await deleteDuplicates(deps, targets(2), disk({ async remove() { throw failWith(code); } }));
    assertOnlyFailure(thrown, 2, /삭제 여부를 확인할 수 없습니다/);
  }
  const ignored = await deleteDuplicates(deps, targets(2), disk({ async remove() {} }));
  assertOnlyFailure(ignored, 2, /삭제 여부를 확인할 수 없습니다/);
  paths.forEach((path, i) => assertState(i + 1, path, true));
});

test('남길 영상이 디스크에 없거나 바뀌었으면 지우지 않는다', async (t) => {
  const { deps, add, group, targets, removed, disk, assertState } = await fixture(t);
  const [kept, target, other] = [add(1), add(2), add(3)];
  group(1, [1, 2]);
  const run = () => deleteDuplicates(deps, targets(2), disk());
  renameSync(kept, kept + '.moved');
  assertOnlyFailure(await run(), 2, /남길 영상을 디스크에서 확인할 수 없습니다/);
  writeFileSync(kept, '다른 내용의 파일');
  assertOnlyFailure(await run(), 2, /남길 영상을 디스크에서 확인할 수 없습니다/);
  assert.deepEqual(removed, []);
  assertState(2, target, true);

  // 다른 영상이 하나라도 확인되면 지울 수 있다.
  deps.db.exec('INSERT INTO duplicate_members VALUES(1, 3, 1, 0)');
  assert.deepEqual(await run(), { deleted: [2], failed: [] });
  assertState(3, other, true);
});

test('남길 영상이 다른 경로로 등록된 같은 파일이면 지우지 않는다', async (t) => {
  const { deps, videosDir, add, group, targets, removed, disk, assertState } = await fixture(t);
  const real = add(1, 'real/a.mp4');
  symlinkSync(join(videosDir, 'real'), join(videosDir, 'alias'), 'junction');
  const alias = add(2, 'alias/a.mp4', false);
  group(1, [1, 2]);
  for (const id of [1, 2]) assertOnlyFailure(await deleteDuplicates(deps, targets(id), disk()), id, /같은 파일/);

  // 공유 이름이 달라 장치 번호가 다르게 나오는 경우
  const otherDevice = disk({
    async identity(path) {
      const info = await lstat(path, { bigint: true });
      return { ino: info.ino, birthtimeNs: info.birthtimeNs, ctimeNs: info.ctimeNs, dev: path === alias ? 1n : 2n };
    },
  });
  assertOnlyFailure(await deleteDuplicates(deps, targets(2), otherDevice), 2, /같은 파일/);
  const noNumber = disk({ identity: async (path) => ({ ...(await otherDevice.identity(path)), ino: 0n }) });
  assertOnlyFailure(await deleteDuplicates(deps, targets(2), noNumber), 2, /서로 다른 파일인지/);
  assert.deepEqual(removed, []);
  assertState(1, real, true);
  assertState(2, alias, true);
});

test('두 요청이 같은 묶음을 나눠 지워도 하나는 남는다', async (t) => {
  const { add, group, targets, post, assertState } = await fixture(t);
  const paths = [add(1), add(2)];
  group(1, [1, 2]);
  const responses = await Promise.all([post(targets(1)), post(targets(2))]);
  assert.deepEqual(responses.map((response) => response.statusCode), [200, 409]);
  assertState(1, paths[0]!, false);
  assertState(2, paths[1]!, true);
});

test('확인하는 동안 기록이나 묶음이 바뀌면 지우지 않는다', async (t) => {
  const { deps, add, group, targets, removed, disk, assertState } = await fixture(t);
  const paths = [add(1), add(2)];
  group(1, [1, 2]);
  const during = (sql: string) => deleteDuplicates(deps, targets(2), disk({
    async info(path) {
      const info = await lstat(path);
      if (path === paths[1]) deps.db.exec(sql);
      return info;
    },
  }));
  assertOnlyFailure(await during('DELETE FROM duplicate_groups'), 2, /바뀌었습니다/);
  group(1, [1, 2]);
  assertOnlyFailure(await during('UPDATE videos SET mtime_ms = 0 WHERE id = 2'), 2, /바뀌었습니다/);
  assert.deepEqual(removed, []);
  paths.forEach((path, i) => assertState(i + 1, path, true));
});

test('파일을 지운 뒤 기록 정리에 실패하면 그 사실을 알린다', async (t) => {
  const { deps, add, group, targets, disk } = await fixture(t);
  add(1);
  const path = add(2);
  group(1, [1, 2]);
  const result = await deleteDuplicates(deps, targets(2), disk({
    async remove(file) {
      await unlink(file);
      deps.db.exec('UPDATE videos SET mtime_ms = 0 WHERE id = 2');
    },
  }));
  assertOnlyFailure(result, 2, /파일은 삭제했지만/);
  assert.equal(existsSync(path), false);
  assert.ok(deps.videos.get(2));
});
