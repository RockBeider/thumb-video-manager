import type { BigIntStats, Stats } from 'node:fs';
import { lstat, unlink } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { DeleteResult, DeleteTarget, Video } from '@tvm/shared';
import type { CoreDeps } from '../../core/contracts.ts';
import { HttpError } from '../../core/errors.ts';
import { removeRecord, requireVideo } from './videos.ts';

export interface Disk {
  info(path: string): Promise<Stats>;
  /** 서로 다른 경로가 같은 파일을 가리키는지 비교할 정보. 파일 번호는 number로 받으면 정밀도를 잃는다. */
  identity(path: string): Promise<Pick<BigIntStats, 'dev' | 'ino' | 'birthtimeNs' | 'ctimeNs'>>;
  remove(path: string): Promise<void>;
}

const localDisk: Disk = {
  info: (path) => lstat(path),
  identity: (path) => lstat(path, { bigint: true }),
  remove: (path) => unlink(path),
};

const UNCERTAIN = '삭제 여부를 확인할 수 없습니다. 드라이브 연결을 확인하고 다시 스캔하세요.';

function describeError(error: unknown): string {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  if (code === undefined) return error instanceof Error ? error.message : String(error);
  if (code === 'EACCES' || code === 'EPERM') return '파일에 접근하거나 지울 권한이 없습니다.';
  if (code === 'EBUSY') return '다른 프로그램이 파일을 사용하고 있습니다.';
  if (code === 'ENOENT') return '파일을 찾을 수 없습니다. 드라이브 연결을 확인하고 다시 스캔하세요.';
  return '드라이브에 접근할 수 없습니다. 연결을 확인하세요.';
}

function parseTargets(body: unknown): DeleteTarget[] {
  const videos = body && typeof body === 'object' ? (body as { videos?: unknown }).videos : undefined;
  const valid = Array.isArray(videos) && videos.length > 0 && videos.every((item: Partial<DeleteTarget> | null) =>
    item !== null && typeof item === 'object' && Number.isSafeInteger(item.id) && item.id! > 0 &&
    typeof item.path === 'string' && Number.isFinite(item.sizeBytes) && Number.isFinite(item.mtimeMs));
  if (!valid || new Set(videos.map((item: DeleteTarget) => item.id)).size !== videos.length) {
    throw new HttpError(400, '삭제할 영상 목록을 확인하세요.');
  }
  return videos;
}

/** 지정한 영상이 하나라도 있는 현재 중복 묶음들의 영상 번호 */
function groupsOf({ db }: CoreDeps, ids: readonly number[]): number[][] {
  const rows = db.prepare(`
    SELECT m.group_id, m.video_id FROM duplicate_members m JOIN videos v ON v.id = m.video_id
    WHERE v.status <> 'missing' AND m.group_id IN
      (SELECT group_id FROM duplicate_members WHERE video_id IN (SELECT value FROM json_each(?)))
    ORDER BY m.group_id, m.video_id`).all(JSON.stringify(ids)) as unknown as { group_id: number; video_id: number }[];
  const groups = Map.groupBy(rows, (row) => row.group_id);
  return [...groups.values()].filter((members) => members.length > 1).map((members) => members.map((row) => row.video_id));
}

const isSameRecord = (video: Video, target: DeleteTarget) =>
  video.path === target.path && video.sizeBytes === target.sizeBytes && video.mtimeMs === target.mtimeMs;

const isUnchanged = (info: Stats, video: Video) =>
  info.isFile() && info.size === video.sizeBytes && Math.trunc(info.mtimeMs) === video.mtimeMs;

/** 하나라도 어긋나면 아무 파일도 지우지 않도록 요청 전체를 먼저 검사한다. */
function checkRequest(deps: CoreDeps, targets: readonly DeleteTarget[]): void {
  const selected = new Set(targets.map((target) => target.id));
  const groups = groupsOf(deps, [...selected]);
  const members = new Set(groups.flat());
  for (const target of targets) {
    if (!members.has(target.id)) throw new HttpError(409, '현재 중복 묶음에 없는 영상이 있어 삭제하지 않았습니다. 목록을 다시 확인하세요.');
    if (!isSameRecord(deps.videos.get(target.id)!, target)) {
      throw new HttpError(409, '선택한 뒤 영상 정보가 바뀌어 삭제하지 않았습니다. 목록을 다시 확인하세요.');
    }
  }
  if (groups.some((group) => group.every((id) => selected.has(id)))) {
    throw new HttpError(409, '모든 영상이 선택된 묶음이 있어 삭제하지 않았습니다. 다른 페이지의 묶음도 확인해 묶음마다 하나 이상 남겨 두세요.');
  }
}

/** 묶음에 남길 영상이 실제로 있고, 지울 파일을 다른 경로로 가리키는 것이 아닌지 확인한다. */
async function checkKept(deps: CoreDeps, disk: Disk, video: Video, group: readonly number[], selected: ReadonlySet<number>) {
  const target = await disk.identity(video.path);
  let reason = '묶음에 남길 영상을 디스크에서 확인할 수 없습니다. 드라이브 연결을 확인하고 다시 스캔하세요.';
  for (const kept of deps.videos.getMany(group.filter((id) => !selected.has(id)))) {
    try {
      if (!isUnchanged(await disk.info(kept.path), kept)) continue;
      const other = await disk.identity(kept.path);
      if (!target.ino || !other.ino) {
        reason = '남길 영상과 서로 다른 파일인지 확인할 수 없는 드라이브입니다.';
        continue;
      }
      // 같은 서버라도 공유 이름이 다르면 장치 번호가 다를 수 있어 생성, 변경 시각까지 비교한다.
      const isSameFile = target.ino === other.ino &&
        (target.dev === other.dev || (target.birthtimeNs === other.birthtimeNs && target.ctimeNs === other.ctimeNs));
      if (!isSameFile) return;
      reason = '묶음에 남길 영상과 실제로 같은 파일입니다. 같은 폴더를 두 경로로 등록했는지 확인하세요.';
    } catch {
      // 이 영상은 확인할 수 없으므로 묶음의 다른 영상을 확인한다.
    }
  }
  throw new Error(reason);
}

async function removeFile(disk: Disk, path: string): Promise<void> {
  try {
    await disk.remove(path);
  } catch (error) {
    const refused = ['EACCES', 'EPERM', 'EBUSY'].includes((error as NodeJS.ErrnoException).code ?? '');
    throw refused ? error : new Error(UNCERTAIN);
  }
  // 연결이 끊긴 드라이브도 ENOENT를 돌려주므로 상위 폴더에 접근되는지도 확인한다.
  const gone = await disk.info(path).then(() => false, (error) => error.code === 'ENOENT');
  const reachable = await disk.info(dirname(path)).then(() => true, () => false);
  if (!gone || !reachable) throw new Error(UNCERTAIN);
}

async function deleteOne(deps: CoreDeps, disk: Disk, target: DeleteTarget, selected: ReadonlySet<number>): Promise<void> {
  const current = () => {
    const video = requireVideo(deps, target.id);
    const groups = groupsOf(deps, [target.id]);
    if (!isSameRecord(video, target) || !groups.length) throw new Error('삭제 중 영상이나 중복 묶음이 바뀌었습니다. 목록을 다시 확인하세요.');
    return { video, groups };
  };
  const { video, groups } = current();
  for (const group of groups) await checkKept(deps, disk, video, group, selected);
  const info = await disk.info(video.path);
  if (!isUnchanged(info, video)) throw new Error('파일 크기 또는 수정 시각이 바뀌었습니다. 다시 스캔하세요.');
  if (!(info.mode & 0o200)) throw new Error('읽기 전용 파일입니다. 지우려면 파일 속성에서 읽기 전용을 해제하세요.');
  // 디스크를 확인하는 동안 스캔이나 중복 검사가 끝났을 수 있다.
  if (JSON.stringify(current().groups) !== JSON.stringify(groups)) throw new Error('삭제 중 중복 묶음이 바뀌었습니다. 목록을 다시 확인하세요.');

  await removeFile(disk, video.path);
  try {
    await removeRecord(deps, video);
  } catch (error) {
    console.warn('영상 기록 정리 실패', video.path, error);
    throw new Error('파일은 삭제했지만 영상 기록을 정리하지 못했습니다. 다시 스캔하세요.');
  }
}

let queue: Promise<unknown> = Promise.resolve();

/**
 * 중복 묶음에서 고른 영상을 휴지통을 거치지 않고 지운다. 지울 경로는 DB에서만 가져온다.
 * 두 요청이 같은 묶음의 영상을 나눠 지워 모두 사라지지 않도록 한 요청씩 처리한다.
 */
export function deleteDuplicates(deps: CoreDeps, body: unknown, disk = localDisk): Promise<DeleteResult> {
  const run = queue.then(async () => {
    const targets = parseTargets(body);
    checkRequest(deps, targets);
    const selected = new Set(targets.map((target) => target.id));
    const result: DeleteResult = { deleted: [], failed: [] };
    for (const target of targets) {
      try {
        await deleteOne(deps, disk, target, selected);
        result.deleted.push(target.id);
      } catch (error) {
        result.failed.push({ id: target.id, reason: describeError(error) });
      }
    }
    return result;
  });
  queue = run.catch(() => {});
  return run;
}
