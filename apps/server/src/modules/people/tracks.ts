import type { DatabaseSync } from 'node:sqlite';
import { transaction } from '../../core/db.ts';
import { cluster, pack } from './cluster.ts';
import { type FaceSpace, isMasked } from './space.ts';
import { average, fromBlob, toBlob } from './vector.ts';

/** 이보다 적게 잡힌 얼굴은 잘못 찾은 것이 많아 등장으로 치지 않는다. */
const MIN_TRACK_FACES = 10;

interface TrackFace {
  embedding: Float32Array;
  mask: number;
}

export interface TrackSummary {
  centroid: Float32Array;
  masked: boolean;
  /** centroid를 만드는 데 쓴 얼굴 수 */
  faceCount: number;
}

/** 마스크를 벗은 얼굴이 충분하거나 모두 벗었으면 그 얼굴만으로 등장을 대표한다. */
export function summarize(faces: readonly TrackFace[]): TrackSummary {
  const bare = faces.filter((face) => !isMasked(face));
  const masked = bare.length < Math.min(MIN_TRACK_FACES, faces.length);
  const used = masked ? faces.filter(isMasked) : bare;
  return { centroid: average(used.map(({ embedding }) => embedding)), masked, faceCount: used.length };
}

/** 한 영상의 얼굴을 사람별로 묶어 등장마다 얼굴 번호를 준다. */
export async function findTracks(faces: readonly TrackFace[], space: FaceSpace, signal: AbortSignal): Promise<number[][]> {
  const vectors = pack(faces.map((face) => space.project(face.embedding, isMasked(face))));
  const groups = await cluster({ vectors, weights: faces.map(() => 1), fixed: 0, blocked: [], threshold: space.sameTrack }, signal);
  return groups.filter((group) => group.length >= MIN_TRACK_FACES);
}

interface FaceRow extends TrackFace {
  id: number;
  track: number | null;
}

/** 확정한 인물이 나온 영상은 사용자가 확인한 등장이 바뀌지 않게 건드리지 않는다. */
const UNCONFIRMED = `NOT EXISTS (SELECT 1 FROM face_tracks t JOIN people p ON p.id = t.person_id AND p.confirmed = 1 WHERE t.video_id = s.video_id)`;

/** 분석이 끝나 비교 방법이 정해지면 저장된 얼굴로 등장을 다시 만든다. 얼굴 구성이 같은 등장은 번호를 유지한다. */
export async function rebuildTracks(db: DatabaseSync, algo: string, space: FaceSpace, signal: AbortSignal): Promise<void> {
  const videos = db.prepare(`SELECT s.video_id AS id FROM face_scans s WHERE s.algo = ? AND s.sheet_file IS NOT NULL AND ${UNCONFIRMED}`).all(algo);
  const unconfirmed = db.prepare(`SELECT 1 FROM face_scans s WHERE s.video_id = ? AND ${UNCONFIRMED}`);
  const select = db.prepare('SELECT id, track_id AS track, embedding, mask FROM faces WHERE video_id = ? AND excluded = 0 ORDER BY id');
  const read = (video: number) => select.all(video).map((row): FaceRow => ({ id: row.id as number, track: row.track as number | null, embedding: fromBlob(row.embedding), mask: row.mask as number }));
  const fingerprint = (faces: readonly FaceRow[]) => faces.map(({ id, track }) => `${id}:${track}`).join();

  for (const row of videos) {
    const video = row.id as number;
    const faces = read(video);
    const groups = await findTracks(faces, space, signal);
    transaction(db, () => {
      // 묶는 동안 사용자가 고친 영상은 그대로 둔다.
      if (unconfirmed.get(video) && fingerprint(read(video)) === fingerprint(faces)) saveTracks(db, video, faces, groups);
    });
    // 영상이 많아도 그동안 다른 요청에 응답하게 한다.
    await new Promise((resolve) => setImmediate(resolve));
  }
}

function saveTracks(db: DatabaseSync, video: number, faces: readonly FaceRow[], groups: readonly number[][]): void {
  const old = new Map(
    [...Map.groupBy(faces.filter(({ track }) => track !== null), ({ track }) => track!)].map(([track, list]) => [list.map(({ id }) => id).join(), track]),
  );
  const person = new Map(db.prepare('SELECT id, person_id AS person FROM face_tracks WHERE video_id = ?').all(video).map((row) => [row.id as number, row.person as number | null]));
  const insert = db.prepare('INSERT INTO face_tracks (video_id, person_id, centroid, masked, face_count) VALUES (?, ?, ?, ?, ?)');
  const update = db.prepare('UPDATE face_tracks SET centroid = ?, masked = ?, face_count = ? WHERE id = ?');
  const setTrack = db.prepare('UPDATE faces SET track_id = ? WHERE id = ?');
  const trackOf = new Map<number, number>();
  const kept = new Set<number>();
  for (const group of groups) {
    const list = group.map((i) => faces[i]!);
    const { centroid, masked, faceCount } = summarize(list);
    const values = [toBlob(centroid), Number(masked), faceCount] as const;
    let track = old.get(list.map(({ id }) => id).join());
    if (track === undefined) {
      // 인물 번호가 덜 바뀌도록 얼굴이 가장 많이 겹치는 이전 등장의 인물을 이어받는다.
      const [previous] = [...Map.groupBy(list.filter((face) => face.track !== null), (face) => face.track!)].sort(([, a], [, b]) => b.length - a.length);
      track = Number(insert.run(video, previous ? (person.get(previous[0]) ?? null) : null, ...values).lastInsertRowid);
    } else {
      update.run(...values, track);
    }
    kept.add(track);
    for (const { id } of list) trackOf.set(id, track);
  }
  for (const { id, track } of faces) if ((trackOf.get(id) ?? null) !== track) setTrack.run(trackOf.get(id) ?? null, id);
  const remove = db.prepare('DELETE FROM face_tracks WHERE id = ?');
  for (const id of person.keys()) if (!kept.has(id)) remove.run(id);
}
