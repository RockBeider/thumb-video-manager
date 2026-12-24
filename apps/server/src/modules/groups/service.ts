import type { DatabaseSync } from 'node:sqlite';
import { isAbsolute, resolve } from 'node:path';
import type { Group } from '@tvm/shared';
import { transaction } from '../../core/db.ts';
import { HttpError } from '../../core/errors.ts';
import { GROUP_STATE } from '../../core/groups.ts';
import { containsPath } from '../../core/paths.ts';

const MAX_NAME = 50;

interface GroupRow {
  id: number;
  name: string;
}

function findGroup(db: DatabaseSync, id: number): GroupRow {
  const row = db.prepare('SELECT id, name FROM video_groups WHERE id = ?').get(id) as GroupRow | undefined;
  if (!row) throw new HttpError(404, '그룹을 찾을 수 없습니다.');
  return row;
}

const foldersOf = (db: DatabaseSync, id: number) =>
  db.prepare('SELECT path FROM group_folders WHERE group_id = ? ORDER BY path').all(id).map((row) => row.path as string);

function toGroup(db: DatabaseSync, { id, name }: GroupRow): Group {
  const counts = db.prepare(`
    SELECT COUNT(*) FILTER (WHERE state IN ('video', 'folder')) AS videoCount, COUNT(*) FILTER (WHERE state = 'excluded') AS excludedCount
    FROM (SELECT ${GROUP_STATE} AS state FROM video_groups g JOIN videos v ON v.status <> 'missing' WHERE g.id = ?)`);
  return { id, name, folders: foldersOf(db, id), ...(counts.get(id) as { videoCount: number; excludedCount: number }) };
}

export function listGroups(db: DatabaseSync): Group[] {
  const rows = db.prepare('SELECT id, name FROM video_groups ORDER BY name COLLATE NOCASE').all() as unknown as GroupRow[];
  return rows.map((row) => toGroup(db, row));
}

export const getGroup = (db: DatabaseSync, id: number): Group => toGroup(db, findGroup(db, id));

/** 이름을 정리하고 겹치는지 확인한다. SQLite의 NOCASE는 영문만 구분 없이 비교한다. */
function checkName(db: DatabaseSync, input: string, ownId: number | null): string {
  const name = input.trim().replace(/\s+/g, ' ');
  if (!name) throw new HttpError(400, '그룹 이름을 입력하세요.');
  if (name.length > MAX_NAME) throw new HttpError(400, `그룹 이름은 ${MAX_NAME}자까지 쓸 수 있습니다.`);
  const same = db.prepare('SELECT id FROM video_groups WHERE name = ?').get(name);
  if (same && same.id !== ownId) throw new HttpError(409, `이미 있는 그룹입니다: ${name}`);
  return name;
}

export function createGroup(db: DatabaseSync, input: string): Group {
  const name = checkName(db, input, null);
  const { lastInsertRowid } = db.prepare('INSERT INTO video_groups (name, created_at) VALUES (?, ?)').run(name, Date.now());
  return getGroup(db, Number(lastInsertRowid));
}

export function renameGroup(db: DatabaseSync, id: number, input: string): Group {
  findGroup(db, id);
  db.prepare('UPDATE video_groups SET name = ? WHERE id = ?').run(checkName(db, input, id), id);
  return getGroup(db, id);
}

export function removeGroup(db: DatabaseSync, id: number): void {
  const { changes } = db.prepare('DELETE FROM video_groups WHERE id = ?').run(id);
  if (!changes) throw new HttpError(404, '그룹을 찾을 수 없습니다.');
}

export function setGroupFolder(db: DatabaseSync, id: number, input: string, included: boolean): void {
  findGroup(db, id);
  const folders = foldersOf(db, id);
  if (!isAbsolute(input)) throw new HttpError(400, '폴더의 전체 경로가 필요합니다.');
  const path = resolve(input);
  const remove = db.prepare('DELETE FROM group_folders WHERE group_id = ? AND path = ?');

  if (!included) {
    transaction(db, () => {
      remove.run(id, path);
      // 제외는 폴더 지정에 딸린 예외다. 남겨 두면 나중에 같은 폴더를 다시 지정할 때 일부가 이유 없이 빠진다.
      db.prepare(`
        DELETE FROM group_videos WHERE group_id = ? AND excluded = 1 AND video_id NOT IN (
          SELECT v.id FROM video_groups g JOIN videos v WHERE g.id = ? AND ${GROUP_STATE} = 'excluded')`).run(id, id);
    });
    return;
  }

  const roots = db.prepare('SELECT path FROM folders').all().map((row) => row.path as string);
  if (!roots.some((root) => containsPath(root, path))) throw new HttpError(400, '등록한 영상 폴더 안에 있는 폴더만 지정할 수 있습니다.');
  // 상위 폴더가 이미 있으면 바뀌는 것이 없다.
  if (folders.some((folder) => containsPath(folder, path))) return;
  transaction(db, () => {
    for (const folder of folders) if (containsPath(path, folder)) remove.run(id, folder);
    db.prepare('INSERT INTO group_folders (group_id, path) VALUES (?, ?)').run(id, path);
  });
}

/** 영상을 넣거나 뺀다. 폴더 지정으로 들어온 영상을 빼면 그 영상만 제외로 기록한다. 소속이 바뀐 영상 수를 반환한다. */
export function setGroupVideos(db: DatabaseSync, id: number, videoIds: number[], included: boolean): number {
  findGroup(db, id);
  const states = db.prepare(`
    SELECT v.id, ${GROUP_STATE} AS state FROM video_groups g JOIN videos v
    WHERE g.id = ? AND v.id IN (SELECT value FROM json_each(?))`);
  const clear = db.prepare('DELETE FROM group_videos WHERE group_id = ? AND video_id = ?');
  const save = db.prepare('INSERT INTO group_videos (group_id, video_id, excluded) VALUES (?, ?, ?)');

  return transaction(db, () => {
    const read = () => states.all(id, JSON.stringify(videoIds)) as { id: number; state: string }[];
    const isMember = (state: string) => state === 'video' || state === 'folder';
    const targets = read().filter(({ state }) => isMember(state) !== included);
    for (const video of targets) clear.run(id, video.id);
    // 직접 지정이나 제외 기록을 지운 것만으로 원하는 상태가 되지 않은 영상에만 기록을 남긴다.
    const remaining = new Map(read().map(({ id: videoId, state }) => [videoId, isMember(state)]));
    for (const video of targets) if (remaining.get(video.id) !== included) save.run(id, video.id, included ? 0 : 1);
    return targets.length;
  });
}
