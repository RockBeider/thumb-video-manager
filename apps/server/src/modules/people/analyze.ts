import { access, readdir } from 'node:fs/promises';
import type { Video } from '@tvm/shared';
import type { AppDeps, Frame, JobContext, PeopleAnalyzeOptions } from '../../core/contracts.ts';
import { removeOrphanSheets } from '../../core/faces.ts';
import { sampleTimes } from '../../core/frames.ts';
import { groupFilter } from '../../core/groups.ts';
import { requireImages } from '../../core/image-dir.ts';
import { assignPeople } from './assign.ts';
import { type FaceSpace, readSpace } from './space.ts';
import type { FaceStore, FoundFace } from './store.ts';
import { findTracks, rebuildTracks } from './tracks.ts';

/** 저장된 미리보기는 얼굴 인식에 작아서 따로 뽑는다. 장면 수 설정과 관계없이 기준값을 시험한 조건을 유지한다. */
const SCENE_COUNT = 100;
const SCENE_SIZE = 1280;

export type AnalyzeOptions = PeopleAnalyzeOptions;

type AnalyzeDeps = Omit<AppDeps, 'people'>;

async function findTargets({ db, paths, faces }: AnalyzeDeps, { videoIds, groupId, force }: AnalyzeOptions): Promise<number[]> {
  const group = groupId === undefined ? null : groupFilter(groupId);
  const rows = db
    .prepare(
      `SELECT v.id, s.sheet_file, (s.algo IS NOT ? OR s.source_size IS NOT v.size_bytes OR s.source_mtime_ms IS NOT v.mtime_ms) AS stale
       FROM videos v LEFT JOIN face_scans s ON s.video_id = v.id
       WHERE v.status = 'ok' AND v.id NOT IN (SELECT video_id FROM face_excluded_videos)
         ${videoIds ? 'AND v.id IN (SELECT value FROM json_each(?))' : ''} ${group ? `AND ${group.sql}` : ''}
       ORDER BY v.id`,
    )
    .all(faces.algo, ...(videoIds ? [JSON.stringify(videoIds)] : []), ...(group?.params ?? []));
  const sheets = new Set(await readdir(paths.facesDir));
  return rows.filter((row) => force || row.stale || (row.sheet_file && !sheets.has(row.sheet_file as string))).map((row) => row.id as number);
}

type Extracted = { video: Video; frames: Frame[] } | { video: Video; error: unknown } | null;

async function extract(deps: AnalyzeDeps, id: number, signal: AbortSignal): Promise<Extracted> {
  const video = deps.videos.get(id);
  if (video?.status !== 'ok') return null;
  try {
    if (!(await access(video.path).then(() => true, () => false))) throw new Error('영상 파일을 찾을 수 없습니다.');
    const frames = await deps.frames.extractAt(video, sampleTimes(video, SCENE_COUNT), { size: SCENE_SIZE, signal });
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

export async function analyzePeople(deps: AnalyzeDeps, store: FaceStore, options: AnalyzeOptions, ctx: JobContext): Promise<void> {
  const { signal, progress } = ctx;
  if (!deps.ffmpeg.locate('ffmpeg')) throw new Error('ffmpeg 실행 파일을 찾을 수 없습니다. 설정에서 경로를 지정하세요.');
  await requireImages(deps.paths);
  await removeOrphanSheets(deps);
  const targets = await findTargets(deps, options);
  progress({ processed: 0, total: targets.length });
  if (targets.length) await deps.faces.prepare({ signal, onMessage: (message) => progress({ message }) });

  const { algo } = deps.faces;
  const before = readSpace(deps.db, algo);
  let done = 0;
  const failures: string[] = [];
  let next: Promise<Extracted> | null = null;
  try {
    for (const [i, id] of targets.entries()) {
      const current: Extracted = await (next ?? extract(deps, id, signal));
      signal.throwIfAborted();
      // 얼굴을 찾는 동안 다음 영상의 장면을 미리 뽑는다.
      const following = targets[i + 1];
      next = following === undefined ? null : extract(deps, following, signal);
      if (current) {
        const { video } = current;
        progress({ message: `얼굴 찾는 중: ${video.fileName}` });
        try {
          if ('error' in current) throw current.error;
          if (await analyzeOne(deps, store, before, video, current.frames, signal)) done++;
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
  const summary = `분석 ${done}, 실패 ${failures.length}, 인물 ${people}명`;
  progress({ message: failures.length ? `${summary} (${failures[0]}${failures.length > 1 ? ' 등' : ''})` : summary });
}
