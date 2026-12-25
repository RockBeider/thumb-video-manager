import { access, readdir } from 'node:fs/promises';
import type { Video } from '@tvm/shared';
import type { AppDeps, Frame, JobContext } from '../../core/contracts.ts';
import { sampleTimes } from '../../core/frames.ts';
import { requireImages } from '../../core/image-dir.ts';
import { isUserCover, type AssetStore } from './assets.ts';
import { COVER_MAX_SIZE, encodeFrame, encodeSprite } from './images.ts';
import { pickCandidates, scoreFrames } from './score.ts';

export interface GenerateOptions {
  videoIds?: number[] | undefined;
  force?: boolean | undefined;
}

interface TargetRow {
  id: number;
  stale: number;
  sprite_file: string | null;
  cover_file: string | null;
}

export const coverSize = ({ width, height }: Pick<Video, 'width' | 'height'>): number =>
  Math.min(COVER_MAX_SIZE, Math.max(width ?? 0, height ?? 0) || COVER_MAX_SIZE);

async function findTargets({ db, paths }: AppDeps, { videoIds, force }: GenerateOptions): Promise<number[]> {
  const rows = db
    .prepare(
      `SELECT v.id, a.sprite_file, a.cover_file,
         (a.source_size IS NOT v.size_bytes OR a.source_mtime_ms IS NOT v.mtime_ms) AS stale
       FROM videos v LEFT JOIN video_assets a ON a.video_id = v.id
       WHERE v.status = 'ok' ${videoIds ? 'AND v.id IN (SELECT value FROM json_each(?))' : ''} ORDER BY v.id`,
    )
    .all(...(videoIds ? [JSON.stringify(videoIds)] : [])) as unknown as TargetRow[];
  if (force) return rows.map((row) => row.id);

  const sprites = new Set(await readdir(paths.spritesDir));
  const covers = new Set(await readdir(paths.coversDir));
  return rows
    .filter((row) => row.stale || !sprites.has(row.sprite_file ?? '') || !covers.has(row.cover_file ?? ''))
    .map((row) => row.id);
}

export async function generateAssets(deps: AppDeps, assets: AssetStore, options: GenerateOptions, ctx: JobContext): Promise<void> {
  if (!deps.ffmpeg.locate('ffmpeg')) throw new Error('ffmpeg 실행 파일을 찾을 수 없습니다. 설정에서 경로를 지정하세요.');
  await requireImages(deps.paths);

  const targets = await findTargets(deps, options);
  let done = 0;
  const failures: string[] = [];
  ctx.progress({ processed: 0, total: targets.length });
  for (const [i, id] of targets.entries()) {
    ctx.signal.throwIfAborted();
    // 앞선 영상을 처리하는 동안 목록에서 지워졌을 수 있다.
    const video = deps.videos.get(id);
    if (video?.status === 'ok') {
      ctx.progress({ message: `만드는 중: ${video.fileName}` });
      try {
        await generateOne(deps, assets, video, ctx.signal);
        done++;
      } catch (error) {
        ctx.signal.throwIfAborted();
        failures.push(`${video.fileName}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    ctx.progress({ processed: i + 1 });
  }
  const summary = `완료 ${done}, 실패 ${failures.length}`;
  ctx.progress({ message: failures.length ? `${summary} (${failures[0]}${failures.length > 1 ? ' 등' : ''})` : summary });
}

async function generateOne(deps: AppDeps, assets: AssetStore, video: Video, signal: AbortSignal): Promise<void> {
  const exists = (file: string) => access(file).then(() => true, () => false);
  if (!(await exists(video.path))) throw new Error('영상 파일을 찾을 수 없습니다.');

  const { frameCount, tileSize } = deps.settings.get();
  const frames = await deps.frames.extractAt(video, sampleTimes(video, frameCount), { size: tileSize, signal });
  if (!frames.length) throw new Error('장면을 읽을 수 없습니다.');
  const candidates = pickCandidates(scoreFrames(frames), video.durationSec ?? 0);
  const sprite = await encodeSprite(frames);

  const current = assets.get(video.id);
  const coverFile = current?.cover_file ?? null;
  const lostCover = coverFile && !(await exists(`${deps.paths.coversDir}/${coverFile}`)) ? coverFile : null;
  let cover = null;
  if (!isUserCover(current) || lostCover) {
    const { timeSec } = candidates[0]!;
    const [large] = await deps.frames.extractAt(video, [timeSec], { size: coverSize(video), signal });
    const frame: Frame = large ?? frames.find((f) => f.timeSec === timeSec)!;
    cover = { image: await encodeFrame(frame), timeSec };
  }

  signal.throwIfAborted();
  // 해시 저장이 실패하면 생성물도 기록하지 않아 다음 실행에서 함께 다시 만든다.
  deps.hasher.saveFrameHashes(video, frames);
  await assets.saveGenerated(video, { cover, sprite, candidates, lostCover });
}
