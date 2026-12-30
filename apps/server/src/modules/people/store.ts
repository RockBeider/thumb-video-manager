import sharp from 'sharp';
import { FACE_SHEET, type Video } from '@tvm/shared';
import type { CoreDeps, DetectedFace } from '../../core/contracts.ts';
import { transaction } from '../../core/db.ts';
import { removeImage, saveImage } from '../../core/image-files.ts';
import type { FaceSpace } from './space.ts';
import { summarize, type TrackSummary } from './tracks.ts';
import { dot, fromBlob, toBlob } from './vector.ts';

export type FoundFace = DetectedFace & { timeSec: number };

/** 얼굴을 왼쪽 위부터 차례로 모은 이미지 */
async function encodeSheet(tiles: readonly Buffer[]): Promise<Buffer> {
  const { cols, tileSize } = FACE_SHEET;
  const width = Math.min(cols, tiles.length) * tileSize;
  const height = Math.ceil(tiles.length / cols) * tileSize;
  const canvas = Buffer.alloc(width * height * 3);
  for (const [i, tile] of tiles.entries()) {
    const left = (i % cols) * tileSize * 3;
    const top = Math.floor(i / cols) * tileSize;
    for (let y = 0; y < tileSize; y++) tile.copy(canvas, (top + y) * width * 3 + left, y * tileSize * 3, (y + 1) * tileSize * 3);
  }
  return sharp(canvas, { raw: { width, height, channels: 3 } }).jpeg({ quality: 80 }).toBuffer();
}

export function createFaceStore({ db, paths }: Pick<CoreDeps, 'db' | 'paths'>) {
  /** 영상의 얼굴 기록을 지우고 함께 지울 시트 파일 이름을 준다. */
  const clear = (videoId: number): string | null => {
    const scan = db.prepare('SELECT sheet_file FROM face_scans WHERE video_id = ?').get(videoId) as { sheet_file: string | null } | undefined;
    for (const table of ['faces', 'face_tracks', 'face_scans']) db.prepare(`DELETE FROM ${table} WHERE video_id = ?`).run(videoId);
    return scan?.sheet_file ?? null;
  };

  /** 다시 분석해도 사용자가 확정한 인물이 유지되도록 이전 등장과 가장 닮은 새 등장에 이어 준다. */
  const inherit = (videoId: number, algo: string, tracks: readonly TrackSummary[], { project, samePerson }: FaceSpace): Map<number, number> => {
    const old = db
      .prepare(
        `SELECT t.person_id, t.centroid, t.masked FROM face_tracks t
         JOIN people p ON p.id = t.person_id AND p.confirmed = 1
         JOIN face_scans s ON s.video_id = t.video_id AND s.algo = ?
         WHERE t.video_id = ?`,
      )
      .all(algo, videoId)
      .map((row) => ({ person: row.person_id as number, centroid: project(fromBlob(row.centroid), row.masked === 1) }));
    const projected = tracks.map(({ centroid, masked }) => project(centroid, masked));
    const pairs = old.flatMap(({ person, centroid }) => projected.map((other, track) => ({ person, track, similarity: dot(centroid, other) })));
    const result = new Map<number, number>();
    for (const { person, track, similarity } of pairs.sort((a, b) => b.similarity - a.similarity)) {
      if (similarity >= samePerson && !result.has(track)) result.set(track, person);
    }
    return result;
  };

  return {
    /** tracks는 등장마다 faces의 번호 목록. 분석하는 동안 영상이 바뀌었거나 제외되었으면 저장하지 않고 false를 준다. */
    async save(video: Video, algo: string, faces: readonly FoundFace[], tracks: readonly number[][], space: FaceSpace): Promise<boolean> {
      const sheet = faces.length ? await saveImage(paths.facesDir, video.id, await encodeSheet(faces.map(({ tile }) => tile))) : null;
      let unused: string | null = sheet;
      try {
        return transaction(db, () => {
          const valid = db
            .prepare('SELECT 1 FROM videos WHERE id = ? AND size_bytes = ? AND mtime_ms = ? AND id NOT IN (SELECT video_id FROM face_excluded_videos)')
            .get(video.id, video.sizeBytes, video.mtimeMs);
          if (!valid) return false;

          const summaries = tracks.map((track) => summarize(track.map((i) => faces[i]!)));
          const people = inherit(video.id, algo, summaries, space);
          const old = clear(video.id);
          db.prepare(
            'INSERT INTO face_scans (video_id, algo, sheet_file, source_size, source_mtime_ms, scanned_at, tile_size) VALUES (?, ?, ?, ?, ?, ?, ?)',
          ).run(video.id, algo, sheet, video.sizeBytes, video.mtimeMs, Date.now(), FACE_SHEET.tileSize);
          const trackOf = new Map<number, number>();
          const insertTrack = db.prepare('INSERT INTO face_tracks (video_id, person_id, centroid, masked, face_count) VALUES (?, ?, ?, ?, ?)');
          for (const [i, track] of tracks.entries()) {
            const { centroid, masked, faceCount } = summaries[i]!;
            const id = Number(insertTrack.run(video.id, people.get(i) ?? null, toBlob(centroid), Number(masked), faceCount).lastInsertRowid);
            for (const face of track) trackOf.set(face, id);
          }
          const insertFace = db.prepare('INSERT INTO faces (video_id, track_id, time_sec, box, score, mask, tile, embedding) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
          for (const [i, { timeSec, box, score, mask, embedding }] of faces.entries()) {
            insertFace.run(video.id, trackOf.get(i) ?? null, timeSec, JSON.stringify(box), score, mask, i, toBlob(embedding));
          }
          unused = old;
          return true;
        });
      } finally {
        await removeImage(paths.facesDir, unused);
      }
    },
    /**
     * 얼굴 기록은 그대로 두고 시트만 바꾼다. tiles는 faces.tile의 순서다.
     * 그사이 영상이나 얼굴 데이터가 바뀌었으면 저장하지 않고 false를 준다.
     */
    async replaceSheet(video: Video, oldSheet: string, tiles: readonly Buffer[]): Promise<boolean> {
      const sheet = await saveImage(paths.facesDir, video.id, await encodeSheet(tiles));
      let unused = sheet;
      try {
        const { changes } = db
          .prepare(
            `UPDATE face_scans SET sheet_file = ?, tile_size = ?, scanned_at = ?
             WHERE video_id = ? AND sheet_file = ? AND source_size = ? AND source_mtime_ms = ?
               AND EXISTS (SELECT 1 FROM videos v WHERE v.id = video_id AND v.size_bytes = source_size AND v.mtime_ms = source_mtime_ms)`,
          )
          .run(sheet, FACE_SHEET.tileSize, Date.now(), video.id, oldSheet, video.sizeBytes, video.mtimeMs);
        if (changes) unused = oldSheet;
        return changes > 0;
      } finally {
        await removeImage(paths.facesDir, unused);
      }
    },
    clear,
  };
}

export type FaceStore = ReturnType<typeof createFaceStore>;
