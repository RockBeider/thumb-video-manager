import type { CoverCandidate, CoverSource, SpriteInfo, Video } from '@tvm/shared';
import type { CoreDeps } from '../../core/contracts.ts';
import { transaction } from '../../core/db.ts';
import { requireImages, requireNotMoving } from '../../core/image-dir.ts';
import { removeImage, saveImage } from '../../core/image-files.ts';

export interface AssetRow {
  cover_file: string | null;
  cover_source: CoverSource | null;
  cover_candidates: string | null;
  sprite_file: string | null;
  version: number;
}

export interface Generated {
  /** 사용자가 고른 커버가 있어 새로 만들지 않았으면 null */
  cover: { image: Buffer; timeSec: number } | null;
  sprite: { image: Buffer; info: SpriteInfo };
  candidates: CoverCandidate[];
  /** 디스크에서 사라진 커버 파일 이름. 이 커버만은 사용자가 고른 것이어도 새 커버로 바꾼다. */
  lostCover: string | null;
}

export const isUserCover = (row: AssetRow | undefined): boolean =>
  !!row?.cover_file && (row.cover_source === 'frame' || row.cover_source === 'upload');

export function createAssetStore({ db, jobs, paths }: CoreDeps) {
  const get = (videoId: number) =>
    db.prepare('SELECT * FROM video_assets WHERE video_id = ?').get(videoId) as AssetRow | undefined;

  /** 지운 영상의 id를 다른 영상이 다시 쓸 수 있어, 1부터 세면 브라우저가 예전 이미지를 보여준다. 그래서 시각을 쓴다. */
  const nextVersion = (row: AssetRow | undefined) => Math.max((row?.version ?? 0) + 1, Date.now());

  return {
    get,

    async saveCover(videoId: number, image: Buffer, source: CoverSource, timeSec: number | null): Promise<void> {
      await requireImages(paths);
      requireNotMoving(jobs);
      const file = await saveImage(paths.coversDir, videoId, image);
      try {
        const replaced = transaction(db, () => {
          const old = get(videoId);
          db.prepare(
            `INSERT INTO video_assets (video_id, cover_file, cover_source, cover_time_sec, version) VALUES (?, ?, ?, ?, ?)
             ON CONFLICT (video_id) DO UPDATE SET cover_file = excluded.cover_file, cover_source = excluded.cover_source,
               cover_time_sec = excluded.cover_time_sec, version = excluded.version`,
          ).run(videoId, file, source, timeSec, nextVersion(old));
          return old?.cover_file;
        });
        await removeImage(paths.coversDir, replaced);
      } catch (error) {
        await removeImage(paths.coversDir, file);
        throw error;
      }
    },

    async saveGenerated(video: Video, { cover, sprite, candidates, lostCover }: Generated): Promise<void> {
      const spriteFile = await saveImage(paths.spritesDir, video.id, sprite.image);
      let coverFile: string | null = null;
      try {
        if (cover) coverFile = await saveImage(paths.coversDir, video.id, cover.image);
        const unused = transaction(db, () => {
          const old = get(video.id);
          db.prepare(
            `INSERT INTO video_assets (video_id, sprite_file, sprite_info, cover_candidates, source_size, source_mtime_ms, version)
             VALUES (?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (video_id) DO UPDATE SET sprite_file = excluded.sprite_file, sprite_info = excluded.sprite_info,
               cover_candidates = excluded.cover_candidates, source_size = excluded.source_size,
               source_mtime_ms = excluded.source_mtime_ms, version = excluded.version`,
          ).run(video.id, spriteFile, JSON.stringify(sprite.info), JSON.stringify(candidates), video.sizeBytes, video.mtimeMs, nextVersion(old));

          // 만드는 동안 사용자가 커버를 바꿨을 수 있으므로 저장 직전에 다시 확인한다.
          const useCover = cover !== null && (!isUserCover(old) || old?.cover_file === lostCover);
          if (useCover) {
            db.prepare("UPDATE video_assets SET cover_file = ?, cover_source = 'auto', cover_time_sec = ? WHERE video_id = ?").run(
              coverFile,
              cover.timeSec,
              video.id,
            );
          }
          return { sprite: old?.sprite_file, cover: useCover ? old?.cover_file : coverFile };
        });
        await removeImage(paths.spritesDir, unused.sprite);
        await removeImage(paths.coversDir, unused.cover);
      } catch (error) {
        await removeImage(paths.spritesDir, spriteFile);
        await removeImage(paths.coversDir, coverFile);
        throw error;
      }
    },
  };
}

export type AssetStore = ReturnType<typeof createAssetStore>;
