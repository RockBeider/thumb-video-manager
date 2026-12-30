import { access, readdir } from 'node:fs/promises';
import { FACE_SHEET, type Video } from '@tvm/shared';
import type { AppDeps, DetectedFace, Frame, JobContext, PeopleAnalyzeOptions } from '../../core/contracts.ts';
import { removeOrphanSheets } from '../../core/faces.ts';
import { sampleTimes } from '../../core/frames.ts';
import { groupFilter } from '../../core/groups.ts';
import { requireImages } from '../../core/image-dir.ts';
import { assignPeople } from './assign.ts';
import { cropFace } from './crop.ts';
import { type FaceSpace, readSpace } from './space.ts';
import type { FaceStore, FoundFace } from './store.ts';
import { findTracks, rebuildTracks } from './tracks.ts';

/** 저장된 미리보기는 얼굴 인식에 작아서 따로 뽑는다. 장면 수 설정과 관계없이 기준값을 시험한 조건을 유지한다. */
const SCENE_COUNT = 100;
const SCENE_SIZE = 1280;

export type AnalyzeOptions = PeopleAnalyzeOptions;

type AnalyzeDeps = Omit<AppDeps, 'people'>;

interface Target {
  id: number;
  /** 있으면 얼굴을 다시 찾지 않고 이 시트의 이미지만 다시 캡처한다. 고친 내용이 그대로 남는다. */
  recapture: string | null;
}

/** 분석할 영상을 먼저, 얼굴 이미지만 다시 캡처할 영상을 뒤에 둔다. */
async function findTargets({ db, paths, faces }: AnalyzeDeps, { videoIds, groupId, force }: AnalyzeOptions): Promise<Target[]> {
  const group = groupId === undefined ? null : groupFilter(groupId);
  const rows = db
    .prepare(
      `SELECT v.id, s.sheet_file, s.tile_size, (s.algo IS NOT ? OR s.source_size IS NOT v.size_bytes OR s.source_mtime_ms IS NOT v.mtime_ms) AS stale
       FROM videos v LEFT JOIN face_scans s ON s.video_id = v.id
       WHERE v.status = 'ok' AND v.id NOT IN (SELECT video_id FROM face_excluded_videos)
         ${videoIds ? 'AND v.id IN (SELECT value FROM json_each(?))' : ''} ${group ? `AND ${group.sql}` : ''}
       ORDER BY v.id`,
    )
    .all(faces.algo, ...(videoIds ? [JSON.stringify(videoIds)] : []), ...(group?.params ?? []));
  const sheets = new Set(await readdir(paths.facesDir));
  const targets = rows.flatMap((row): Target[] => {
    const id = row.id as number;
    if (force || row.stale) return [{ id, recapture: null }];
    const sheet = row.sheet_file as string | null;
    return sheet && (row.tile_size !== FACE_SHEET.tileSize || !sheets.has(sheet)) ? [{ id, recapture: sheet }] : [];
  });
  return [...targets.filter(({ recapture }) => !recapture), ...targets.filter(({ recapture }) => recapture)];
}

/** 저장된 얼굴의 시각과 위치. 시트에 놓인 순서다. */
const savedFaces = ({ db }: AnalyzeDeps, videoId: number) =>
  db
    .prepare('SELECT time_sec, box FROM faces WHERE video_id = ? ORDER BY tile')
    .all(videoId)
    .map((row) => ({ timeSec: row.time_sec as number, box: JSON.parse(row.box as string) as DetectedFace['box'] }));

type Extracted = { video: Video; frames: Frame[] } | { video: Video; error: unknown } | null;

async function extract(deps: AnalyzeDeps, { id, recapture }: Target, signal: AbortSignal): Promise<Extracted> {
  const video = deps.videos.get(id);
  if (video?.status !== 'ok') return null;
  try {
    if (!(await access(video.path).then(() => true, () => false))) throw new Error('영상 파일을 찾을 수 없습니다.');
    const times = recapture ? [...new Set(savedFaces(deps, id).map(({ timeSec }) => timeSec))] : sampleTimes(video, SCENE_COUNT);
    const frames = await deps.frames.extractAt(video, times, { size: SCENE_SIZE, signal });
    if (!frames.length) throw new Error('장면을 읽을 수 없습니다.');
    return { video, frames };
  } catch (error) {
    return { video, error };
  }
}

async function analyzeOne({ faces: engine }: AnalyzeDeps, store: FaceStore, space: FaceSpace, video: Video, frames: Frame[], signal: AbortSignal): Promise<boolean> {
  const faces: FoundFace[] = [];
  for (const frame of frames) {
    signal.throwIfAborted();
    for (const face of await engine.detect(frame)) faces.push({ ...face, timeSec: frame.timeSec });
  }
  const tracks = await findTracks(faces, space, signal);
  return store.save(video, engine.algo, faces, tracks, space);
}

async function recaptureOne(deps: AnalyzeDeps, store: FaceStore, video: Video, sheet: string, frames: Frame[], signal: AbortSignal): Promise<boolean> {
  const frameAt = new Map(frames.map((frame) => [frame.timeSec, frame]));
  const tiles: Buffer[] = [];
  for (const { timeSec, box } of savedFaces(deps, video.id)) {
    signal.throwIfAborted();
    const frame = frameAt.get(timeSec);
    // 일부만 바꾸면 다른 얼굴이 빈 칸이 되므로 이전 시트를 그대로 둔다.
    if (!frame) throw new Error('얼굴이 나온 장면을 읽을 수 없습니다.');
    const [width, height] = [box.width * frame.width, box.height * frame.height];
    tiles.push(await cropFace(frame, { x: box.x * frame.width, y: box.y * frame.height, width, height }, FACE_SHEET.tileSize));
  }
  return tiles.length > 0 && store.replaceSheet(video, sheet, tiles);
}

export async function analyzePeople(deps: AnalyzeDeps, store: FaceStore, options: AnalyzeOptions, ctx: JobContext): Promise<void> {
  const { signal, progress } = ctx;
  if (!deps.ffmpeg.locate('ffmpeg')) throw new Error('ffmpeg 실행 파일을 찾을 수 없습니다. 설정에서 경로를 지정하세요.');
  await requireImages(deps.paths);
  await removeOrphanSheets(deps);
  const targets = await findTargets(deps, options);
  progress({ processed: 0, total: targets.length });
  if (targets.some(({ recapture }) => !recapture)) await deps.faces.prepare({ signal, onMessage: (message) => progress({ message }) });

  const { algo } = deps.faces;
  const before = readSpace(deps.db, algo);
  let done = 0;
  let recaptured = 0;
  const failures: string[] = [];
  let next: Promise<Extracted> | null = null;
  try {
    for (const [i, target] of targets.entries()) {
      const current: Extracted = await (next ?? extract(deps, target, signal));
      signal.throwIfAborted();
      // 얼굴을 찾는 동안 다음 영상의 장면을 미리 뽑는다.
      const following = targets[i + 1];
      next = following === undefined ? null : extract(deps, following, signal);
      if (current) {
        const { video } = current;
        progress({ message: `${target.recapture ? '얼굴 이미지 다시 캡처하는 중' : '얼굴 찾는 중'}: ${video.fileName}` });
        try {
          if ('error' in current) throw current.error;
          if (target.recapture) {
            if (await recaptureOne(deps, store, video, target.recapture, current.frames, signal)) recaptured++;
          } else if (await analyzeOne(deps, store, before, video, current.frames, signal)) done++;
        } catch (error) {
          signal.throwIfAborted();
          failures.push(`${video.fileName}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      progress({ processed: i + 1 });
    }
  } finally {
    await next;
  }

  progress({ message: '같은 사람끼리 묶는 중' });
  const space = readSpace(deps.db, algo);
  await rebuildTracks(deps.db, algo, space, signal);
  await assignPeople(deps.db, algo, space, signal);
  const { people } = deps.db.prepare('SELECT COUNT(*) AS people FROM people').get() as { people: number };
  const summary = `분석 ${done}, ${recaptured ? `얼굴 이미지 다시 캡처 ${recaptured}, ` : ''}실패 ${failures.length}, 인물 ${people}명`;
  progress({ message: failures.length ? `${summary} (${failures[0]}${failures.length > 1 ? ' 등' : ''})` : summary });
}
