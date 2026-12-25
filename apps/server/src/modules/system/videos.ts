import { lstat, unlink } from 'node:fs/promises';
import { dirname, extname, isAbsolute, resolve } from 'node:path';
import type { TrashResult, Video } from '@tvm/shared';
import type { CoreDeps } from '../../core/contracts.ts';
import { HttpError } from '../../core/errors.ts';
import { removeEmptyPeople } from '../../core/faces.ts';
import { createRecycleBin, launch } from './windows.ts';

export function requireVideo(deps: CoreDeps, id: number) {
  const video = deps.videos.get(id);
  if (!video || video.status === 'missing') throw new HttpError(404, '영상을 찾을 수 없습니다.');
  const ext = extname(video.path).toLowerCase();
  if (!isAbsolute(video.path) || !deps.settings.get().videoExtensions.includes(ext) ||
      /^\.(exe|com|bat|cmd|ps1|vbs|js|hta|lnk|url|scr|msi|pif|cpl|reg|wsf)$/i.test(ext)) {
    throw new HttpError(400, '허용된 영상 파일이 아닙니다.');
  }
  return video;
}

async function fileInfo(path: string) {
  const info = await lstat(path).catch(() => null);
  if (!info?.isFile()) throw new HttpError(404, '영상 파일을 찾을 수 없습니다.');
  return info;
}

export async function openVideo(deps: CoreDeps, id: string, action: 'open' | 'reveal', start = launch) {
  if (!/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id))) throw new HttpError(400, '영상 번호를 확인하세요.');
  const video = requireVideo(deps, Number(id));
  await fileInfo(video.path);
  await start(video.path, action);
  return { ok: true };
}

async function cleanAsset(dir: string, name: unknown) {
  if (typeof name !== 'string' || !name) return;
  const file = resolve(dir, name);
  if (dirname(file) !== resolve(dir)) return;
  try {
    await unlink(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('생성물 정리 실패', file, error);
  }
}

export async function removeRecord({ db, paths }: CoreDeps, video: Video) {
  const asset = db.prepare('SELECT cover_file, sprite_file FROM video_assets WHERE video_id = ?').get(video.id);
  const faces = db.prepare('SELECT sheet_file FROM face_scans WHERE video_id = ?').get(video.id);
  const result = db.prepare('DELETE FROM videos WHERE id = ? AND path = ? AND size_bytes = ? AND mtime_ms = ?')
    .run(video.id, video.path, video.sizeBytes, video.mtimeMs);
  if (!result.changes) throw new Error('이동 중 영상 기록이 바뀌었습니다. 다시 스캔하세요.');
  removeEmptyPeople(db);
  await Promise.all([
    cleanAsset(paths.coversDir, asset?.cover_file),
    cleanAsset(paths.spritesDir, asset?.sprite_file),
    cleanAsset(paths.facesDir, faces?.sheet_file),
  ]);
}

export async function trashVideos(deps: CoreDeps, body: unknown, bin = createRecycleBin()): Promise<TrashResult> {
  if (!body || typeof body !== 'object' || !Object.hasOwn(body, 'ids') || Object.keys(body).length !== 1) {
    throw new HttpError(400, '영상 번호 목록만 전달하세요.');
  }
  const { ids } = body as { ids: unknown };
  if (!Array.isArray(ids) || !ids.length ||
      ids.some((id) => !Number.isSafeInteger(id) || id < 1)) {
    throw new HttpError(400, '휴지통에 보낼 영상 번호 목록을 확인하세요.');
  }
  const result: TrashResult = { trashed: [], failed: [] };
  // 앞선 파일을 처리하는 동안 스캔으로 ID가 재사용되어도 다른 영상을 이동하지 않는다.
  const unique = [...new Set<number>(ids)];
  const selected = new Map(deps.videos.getMany(unique).map((video) => [video.id, video]));
  for (const id of unique) {
    try {
      const video = selected.get(id);
      if (!video || video.status === 'missing') throw new HttpError(404, '영상을 찾을 수 없습니다.');
      await bin.check(video.path);
      const info = await fileInfo(video.path);
      const current = requireVideo(deps, id);
      if (current.path !== video.path || current.sizeBytes !== video.sizeBytes || current.mtimeMs !== video.mtimeMs ||
          info.size !== video.sizeBytes || Math.trunc(info.mtimeMs) !== video.mtimeMs) {
        throw new Error('파일 크기 또는 수정 시각이 바뀌었습니다. 다시 스캔하세요.');
      }
      await bin.move(video.path);
      const gone = await lstat(video.path).then(() => false, (error) => error.code === 'ENOENT');
      if (!gone) throw new Error('휴지통 이동을 확인할 수 없습니다.');
      await removeRecord(deps, video);
      result.trashed.push(id);
    } catch (error) {
      const reason = error instanceof Error && !('code' in error) ? error.message : '파일과 휴지통 사용 가능 여부를 확인하세요.';
      result.failed.push({ id, reason });
    }
  }
  return result;
}
