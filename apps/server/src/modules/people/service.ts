import type { FaceRef, FaceScanState, Person, PersonDetail, SuggestionKind, SuggestionListResult, VideoPeople } from '@tvm/shared';
import type { AppDeps } from '../../core/contracts.ts';
import { removeFaceBackups, transaction } from '../../core/db.ts';
import { HttpError } from '../../core/errors.ts';
import { removeEmptyPeople, removeOrphanSheets } from '../../core/faces.ts';
import { requireImages, requireNotMoving } from '../../core/image-dir.ts';
import { removeImage } from '../../core/image-files.ts';
import type { FaceStore } from './store.ts';
import { findSimilarPeople } from './suggest.ts';

const FACE_COLUMNS = 'f.id, f.video_id, f.time_sec, f.tile, s.scanned_at, s.tile_size';
const VISIBLE_FACES = 'faces f JOIN face_tracks t ON t.id = f.track_id JOIN face_scans s ON s.video_id = f.video_id';

const toFace = (row: Record<string, unknown>): FaceRef => ({
  id: row.id as number,
  videoId: row.video_id as number,
  timeSec: row.time_sec as number,
  tile: row.tile as number,
  tileSize: row.tile_size as number,
  sheetVersion: row.scanned_at as number,
});

/** 많이 나온 순. ids를 주면 그 인물만 고른다. */
export function listPeople({ db }: Pick<AppDeps, 'db'>, ids?: readonly number[]): Person[] {
  return db
    .prepare(
      `WITH ranked AS (
         SELECT t.person_id, ${FACE_COLUMNS}, COUNT(*) OVER (PARTITION BY t.person_id) AS face_count,
           ROW_NUMBER() OVER (PARTITION BY t.person_id ORDER BY (f.id IS p.cover_face_id) DESC, f.score DESC, f.id) AS rank
         FROM ${VISIBLE_FACES} JOIN people p ON p.id = t.person_id
         WHERE f.excluded = 0 ${ids ? 'AND t.person_id IN (SELECT value FROM json_each(?))' : ''}
       )
       SELECT p.id AS person_id, p.name, p.confirmed, r.id, r.video_id, r.time_sec, r.tile, r.scanned_at, r.tile_size,
         COALESCE(r.face_count, 0) AS face_count,
         (SELECT COUNT(*) FROM (SELECT video_id FROM face_tracks WHERE person_id = p.id
                                UNION SELECT video_id FROM video_people WHERE person_id = p.id)) AS video_count,
         (SELECT MIN(masked) FROM face_tracks WHERE person_id = p.id) AS masked
       FROM people p LEFT JOIN ranked r ON p.id = r.person_id AND r.rank = 1
       WHERE (r.id IS NOT NULL OR EXISTS (SELECT 1 FROM video_people WHERE person_id = p.id))
         ${ids ? 'AND p.id IN (SELECT value FROM json_each(?))' : ''}
       ORDER BY video_count DESC, r.face_count DESC, p.id`,
    )
    .all(...(ids ? [JSON.stringify(ids), JSON.stringify(ids)] : []))
    .map((row) => ({
      id: row.person_id as number,
      name: row.name as string | null,
      confirmed: row.confirmed === 1,
      masked: row.masked === 1,
      videoCount: row.video_count as number,
      faceCount: row.face_count as number,
      cover: row.id === null ? null : toFace(row),
    }));
}

export function readPerson(deps: Pick<AppDeps, 'db'>, id: number): Person {
  const [person] = listPeople(deps, [id]);
  if (!person) throw new HttpError(404, '인물을 찾을 수 없습니다.');
  return person;
}

export function getPerson({ db, videos }: Pick<AppDeps, 'db' | 'videos'>, id: number): PersonDetail {
  const person = readPerson({ db }, id);
  const rows = db
    .prepare(`SELECT ${FACE_COLUMNS}, f.track_id FROM ${VISIBLE_FACES} WHERE t.person_id = ? AND f.excluded = 0 ORDER BY f.video_id, f.track_id, f.time_sec, f.id`)
    .all(id);
  const manualIds = db.prepare('SELECT video_id FROM video_people WHERE person_id = ?').all(id).map((row) => row.video_id as number);
  const byTrack = Map.groupBy(rows, (row) => row.track_id as number);
  const items = new Map(videos.getMany([...new Set(rows.map((row) => row.video_id as number))]).map((video) => [video.id, video]));
  return {
    ...person,
    manualVideos: videos.getMany(manualIds),
    tracks: [...byTrack].map(([trackId, faces]) => ({ id: trackId, video: items.get(faces[0]!.video_id as number)!, faces: faces.map(toFace) })),
  };
}

/** 제안에서 비교하도록 인물마다 보여줄 얼굴 수 */
const SUGGESTION_FACES = 6;

export function listSuggestions({ db, faces }: Pick<AppDeps, 'db' | 'faces'>, kind: SuggestionKind, limit: number): SuggestionListResult {
  const found = findSimilarPeople(db, faces.algo);
  const pairs = found[kind].slice(0, limit);
  const ids = JSON.stringify([...new Set(pairs.flatMap(({ a, b }) => [a, b]))]);
  // 한 영상의 비슷한 얼굴만 나오지 않도록 영상과 시각 순서로 늘어놓고 고르게 뽑는다.
  const rows = db
    .prepare(
      `WITH ordered AS (
         SELECT ${FACE_COLUMNS}, t.person_id, COUNT(*) OVER (PARTITION BY t.person_id) AS total,
           ROW_NUMBER() OVER (PARTITION BY t.person_id ORDER BY f.video_id, f.time_sec, f.id) - 1 AS position
         FROM ${VISIBLE_FACES} WHERE f.excluded = 0 AND t.person_id IN (SELECT value FROM json_each(?))
       )
       SELECT * FROM ordered WHERE position = 0 OR position * ${SUGGESTION_FACES} / total > (position - 1) * ${SUGGESTION_FACES} / total ORDER BY person_id, position`,
    )
    .all(ids);
  const facesOf = Map.groupBy(rows, (row) => row.person_id as number);
  const people = new Map(listPeople({ db }, JSON.parse(ids) as number[]).map((person) => [person.id, { person, faces: (facesOf.get(person.id) ?? []).map(toFace) }]));
  return {
    items: pairs.map(({ a, b, similarity }) => ({ similarity, pair: [people.get(a)!, people.get(b)!] })),
    totals: { bare: found.bare.length, masked: found.masked.length },
  };
}

export function getVideoPeople({ db, videos, faces }: AppDeps, videoId: number): VideoPeople {
  const video = videos.get(videoId);
  if (!video) throw new HttpError(404, '영상을 찾을 수 없습니다.');
  const scan = db.prepare('SELECT algo, source_size, source_mtime_ms FROM face_scans WHERE video_id = ?').get(videoId);
  const fresh = scan?.algo === faces.algo && scan.source_size === video.sizeBytes && scan.source_mtime_ms === video.mtimeMs;
  const excluded = db.prepare('SELECT 1 FROM face_excluded_videos WHERE video_id = ?').get(videoId);
  const state: FaceScanState = excluded ? 'excluded' : !scan ? 'none' : fresh ? 'done' : 'stale';

  const rows = db
    .prepare(`SELECT ${FACE_COLUMNS}, t.person_id FROM ${VISIBLE_FACES} WHERE f.video_id = ? AND t.person_id IS NOT NULL AND f.excluded = 0 ORDER BY f.time_sec, f.id`)
    .all(videoId);
  const byPerson = Map.groupBy(rows, (row) => row.person_id as number);
  const manual = new Set(db.prepare('SELECT person_id FROM video_people WHERE video_id = ?').all(videoId).map((row) => row.person_id as number));
  return {
    state,
    people: listPeople({ db }, [...byPerson.keys(), ...manual]).map((person) => ({
      person, manual: manual.has(person.id), faces: (byPerson.get(person.id) ?? []).map(toFace),
    })),
  };
}

/** 제외하면 얼굴 데이터도 바로 지운다. 실제로 바뀐 영상 수를 준다. */
export async function setExclusions({ db, paths }: AppDeps, store: FaceStore, videoIds: readonly number[], excluded: boolean): Promise<number> {
  const sheets: (string | null)[] = [];
  const changed = transaction(db, () => {
    const change = db.prepare(
      excluded
        ? 'INSERT OR IGNORE INTO face_excluded_videos SELECT id FROM videos WHERE id = ?'
        : 'DELETE FROM face_excluded_videos WHERE video_id = ?',
    );
    let count = 0;
    for (const id of videoIds) {
      count += Number(change.run(id).changes);
      if (excluded) sheets.push(store.clear(id));
    }
    removeEmptyPeople(db);
    return count;
  });
  await Promise.all(sheets.map((sheet) => removeImage(paths.facesDir, sheet)));
  return changed;
}

/** 이전 버전의 DB 백업까지 모든 얼굴 데이터를 지운다. 분석 제외 목록은 얼굴 정보가 아니므로 남긴다. */
export async function deleteFaceData(deps: AppDeps): Promise<void> {
  const { db, jobs } = deps;
  if (jobs.list().some((job) => job.type === 'faces' && (job.status === 'running' || job.status === 'queued'))) {
    throw new HttpError(409, '인물 분석을 취소하거나 끝난 뒤에 지우세요.');
  }
  requireNotMoving(jobs);
  // 기록만 지우고 얼굴 이미지를 남기는 일이 없게 먼저 확인한다.
  await requireImages(deps.paths);
  transaction(db, () => {
    for (const table of ['people_distinct', 'people', 'faces', 'face_tracks', 'face_scans']) db.exec(`DELETE FROM ${table}`);
  });
  await removeOrphanSheets(deps);
  // 지운 내용이 DB 파일의 빈 공간과 WAL에 남지 않게 한다.
  db.exec('VACUUM; PRAGMA wal_checkpoint(TRUNCATE);');
  removeFaceBackups(deps.paths.dbFile);
}
