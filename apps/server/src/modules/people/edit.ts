import type { DatabaseSync } from 'node:sqlite';
import type { PersonTag } from '@tvm/shared';
import { transaction } from '../../core/db.ts';
import { HttpError } from '../../core/errors.ts';
import { removeEmptyPeople } from '../../core/faces.ts';
import { summarize } from './tracks.ts';
import { fromBlob, toBlob } from './vector.ts';

// 사용자가 인물을 고치는 기능. 고친 인물은 확정으로 바꿔 다음 분석에서 되돌아가지 않게 한다.

const MAX_NAME = 50;

export interface PersonPatch {
  /** null이거나 비어 있으면 이름을 지운다. */
  name?: string | null;
  coverFaceId?: number;
}

function requirePerson(db: DatabaseSync, id: number): string | null {
  const row = db.prepare('SELECT name FROM people WHERE id = ?').get(id);
  if (!row) throw new HttpError(404, '인물을 찾을 수 없습니다.');
  return row.name as string | null;
}

const confirm = (db: DatabaseSync, ids: readonly number[]) =>
  db.prepare('UPDATE people SET confirmed = 1 WHERE id IN (SELECT value FROM json_each(?))').run(JSON.stringify(ids));

const saveDistinct = (db: DatabaseSync, a: number, b: number) =>
  db.prepare('INSERT OR IGNORE INTO people_distinct (person_a, person_b) VALUES (?, ?)').run(Math.min(a, b), Math.max(a, b));

function normalizedName(db: DatabaseSync, input: string | null, id?: number): string | null {
  const name = input?.trim().replace(/\s+/g, ' ') || null;
  if (name && name.length > MAX_NAME) throw new HttpError(400, `이름은 ${MAX_NAME}자까지 쓸 수 있습니다.`);
  const same = name && db.prepare('SELECT id FROM people WHERE name = ?').get(name);
  if (same && same.id !== id) throw new HttpError(409, `이미 있는 이름입니다: ${name}. 기존 인물을 선택하세요.`);
  return name;
}

export function tagPerson(db: DatabaseSync, videoId: number, tag: PersonTag): number {
  return transaction(db, () => {
    if (!db.prepare('SELECT 1 FROM videos WHERE id = ?').get(videoId)) throw new HttpError(404, '영상을 찾을 수 없습니다.');
    let id: number;
    if ('personId' in tag) {
      id = tag.personId;
      requirePerson(db, id);
      confirm(db, [id]);
    } else {
      const name = normalizedName(db, tag.name);
      if (!name) throw new HttpError(400, '인물 이름을 입력하세요.');
      id = Number(db.prepare('INSERT INTO people (name, confirmed, created_at) VALUES (?, 1, ?)').run(name, Date.now()).lastInsertRowid);
    }
    db.prepare('INSERT OR IGNORE INTO video_people (video_id, person_id) VALUES (?, ?)').run(videoId, id);
    return id;
  });
}

export function untagPerson(db: DatabaseSync, videoId: number, personId: number): void {
  transaction(db, () => {
    const result = db.prepare('DELETE FROM video_people WHERE video_id = ? AND person_id = ?').run(videoId, personId);
    if (!result.changes) throw new HttpError(404, '직접 지정한 인물을 찾을 수 없습니다.');
    removeEmptyPeople(db);
  });
}

export function updatePerson(db: DatabaseSync, id: number, { name: input, coverFaceId }: PersonPatch): void {
  transaction(db, () => {
    requirePerson(db, id);
    if (input !== undefined) {
      const name = normalizedName(db, input, id);
      db.prepare('UPDATE people SET name = ? WHERE id = ?').run(name, id);
      if (name) confirm(db, [id]);
    }
    if (coverFaceId !== undefined) {
      const face = db.prepare('SELECT 1 FROM faces f JOIN face_tracks t ON t.id = f.track_id WHERE f.id = ? AND t.person_id = ? AND f.excluded = 0').get(coverFaceId, id);
      if (!face) throw new HttpError(400, '이 인물의 얼굴이 아닙니다.');
      db.prepare('UPDATE people SET cover_face_id = ? WHERE id = ?').run(coverFaceId, id);
    }
  });
}

/** 트랜잭션 안에서 부른다. id의 이름이 없으면 합쳐지는 인물의 이름을 이어받는다. */
function merge(db: DatabaseSync, id: number, others: readonly number[]): void {
  const name = [id, ...others].map((person) => requirePerson(db, person)).find((value) => value !== null) ?? null;
  const merged = new Set([id, ...others]);
  for (const other of others) {
    db.prepare('UPDATE face_tracks SET person_id = ? WHERE person_id = ?').run(id, other);
    db.prepare('INSERT OR IGNORE INTO video_people SELECT video_id, ? FROM video_people WHERE person_id = ?').run(id, other);
    // "다른 사람"이라고 답한 내용도 이어받는다.
    for (const row of db.prepare('SELECT person_a AS a, person_b AS b FROM people_distinct WHERE person_a = ? OR person_b = ?').all(other, other)) {
      const rest = (row.a === other ? row.b : row.a) as number;
      if (!merged.has(rest)) saveDistinct(db, id, rest);
    }
    db.prepare('DELETE FROM people WHERE id = ?').run(other);
  }
  db.prepare('UPDATE people SET name = ? WHERE id = ?').run(name, id);
  confirm(db, [id]);
}

export function mergePeople(db: DatabaseSync, id: number, personIds: readonly number[]): void {
  const others = [...new Set(personIds)];
  if (others.includes(id)) throw new HttpError(400, '같은 인물끼리는 합칠 수 없습니다.');
  transaction(db, () => merge(db, id, others));
}

/** 등장을 다른 인물에게 옮긴다. targetId가 null이면 새 인물로 나눈다. 받은 인물의 번호를 준다. */
export function moveTracks(db: DatabaseSync, id: number, trackIds: readonly number[], targetId: number | null): number {
  return transaction(db, () => {
    requirePerson(db, id);
    if (targetId === id) throw new HttpError(400, '같은 인물에게는 옮길 수 없습니다.');
    const owned = new Set(db.prepare('SELECT id FROM face_tracks WHERE person_id = ?').all(id).map((row) => row.id as number));
    const moved = new Set(trackIds);
    // 화면을 연 뒤에 다시 묶였으면 엉뚱한 영상을 옮기지 않는다.
    if ([...moved].some((track) => !owned.has(track))) throw new HttpError(409, '인물이 그사이 바뀌었습니다. 화면을 새로 고친 뒤 다시 하세요.');
    const all = moved.size === owned.size && !db.prepare('SELECT 1 FROM video_people WHERE person_id = ?').get(id);
    if (targetId === null && all) throw new HttpError(400, '모든 영상을 새 인물로 나눌 수는 없습니다.');
    if (targetId !== null && all) {
      merge(db, targetId, [id]);
      return targetId;
    }
    if (targetId !== null) requirePerson(db, targetId);
    const target = targetId ?? Number(db.prepare('INSERT INTO people (created_at) VALUES (?)').run(Date.now()).lastInsertRowid);
    db.prepare('UPDATE face_tracks SET person_id = ? WHERE id IN (SELECT value FROM json_each(?))').run(target, JSON.stringify([...moved]));
    confirm(db, [id, target]);
    // 나눈 두 인물은 닮았으므로 기록해 두지 않으면 바로 합치기 제안에 나온다.
    saveDistinct(db, id, target);
    return target;
  });
}

export function markDistinct(db: DatabaseSync, a: number, b: number): void {
  if (a === b) throw new HttpError(400, '서로 다른 두 인물이 필요합니다.');
  transaction(db, () => {
    for (const id of [a, b]) requirePerson(db, id);
    saveDistinct(db, a, b);
    confirm(db, [a, b]);
  });
}

/** 잘못 찾은 얼굴을 빼거나 되돌린다. 등장의 얼굴을 모두 빼면 등장도 지우며, 그 뒤에는 되돌려도 인물에 들어가지 않는다. */
export function excludeFaces(db: DatabaseSync, faceIds: readonly number[], excluded: boolean): number {
  return transaction(db, () => {
    const faces = db
      .prepare('SELECT id, track_id AS track FROM faces WHERE excluded = ? AND id IN (SELECT value FROM json_each(?))')
      .all(Number(!excluded), JSON.stringify(faceIds)) as { id: number; track: number | null }[];
    const change = db.prepare('UPDATE faces SET excluded = ? WHERE id = ?');
    for (const { id } of faces) change.run(Number(excluded), id);

    // 다시 분석해도 확정한 인물의 등장은 새로 만들지 않으므로 여기서 대표값을 고친다.
    const select = db.prepare('SELECT embedding, mask FROM faces WHERE track_id = ? AND excluded = 0');
    const update = db.prepare('UPDATE face_tracks SET centroid = ?, masked = ?, face_count = ? WHERE id = ?');
    for (const track of new Set(faces.flatMap((face) => face.track ?? []))) {
      const rest = select.all(track).map((row) => ({ embedding: fromBlob(row.embedding), mask: row.mask as number }));
      if (rest.length) {
        const { centroid, masked, faceCount } = summarize(rest);
        update.run(toBlob(centroid), Number(masked), faceCount, track);
      } else {
        db.prepare('DELETE FROM face_tracks WHERE id = ?').run(track);
      }
    }
    removeEmptyPeople(db);
    return faces.length;
  });
}
