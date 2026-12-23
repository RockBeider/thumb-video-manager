import type { DatabaseSync } from 'node:sqlite';
import type { CoverSource, SpriteInfo, VideoItem, VideoStatus } from '@tvm/shared';
import type { VideoReader } from './contracts.ts';

/** videos와 video_assets를 합친 조회. 뒤에 WHERE, ORDER BY 등을 붙여 쓴다. 별칭은 v와 a다. */
export const VIDEO_SELECT = `
  SELECT v.*, a.video_id AS asset_id, a.cover_source, a.cover_time_sec, a.sprite_info, a.version
  FROM videos v LEFT JOIN video_assets a ON a.video_id = v.id`;

export function toVideoItem(row: Record<string, unknown>): VideoItem {
  return {
    id: row.id as number,
    folderId: row.folder_id as number,
    path: row.path as string,
    fileName: row.file_name as string,
    sizeBytes: row.size_bytes as number,
    mtimeMs: row.mtime_ms as number,
    quickHash: row.quick_hash as string | null,
    durationSec: row.duration_sec as number | null,
    width: row.width as number | null,
    height: row.height as number | null,
    fps: row.fps as number | null,
    videoCodec: row.video_codec as string | null,
    audioCodec: row.audio_codec as string | null,
    bitRate: row.bit_rate as number | null,
    status: row.status as VideoStatus,
    error: row.error as string | null,
    addedAt: row.added_at as number,
    assets:
      row.asset_id == null
        ? null
        : {
            coverSource: row.cover_source as CoverSource | null,
            coverTimeSec: row.cover_time_sec as number | null,
            sprite: row.sprite_info ? (JSON.parse(row.sprite_info as string) as SpriteInfo) : null,
            version: row.version as number,
          },
  };
}

export function createVideoReader(db: DatabaseSync): VideoReader {
  const one = db.prepare(`${VIDEO_SELECT} WHERE v.id = ?`);
  const many = db.prepare(`${VIDEO_SELECT} WHERE v.id IN (SELECT value FROM json_each(?))`);
  return {
    get(id) {
      const row = one.get(id);
      return row ? toVideoItem(row) : null;
    },
    getMany(ids) {
      const byId = new Map(many.all(JSON.stringify(ids)).map((row) => [row.id as number, toVideoItem(row)]));
      return ids.flatMap((id) => byId.get(id) ?? []);
    },
  };
}
