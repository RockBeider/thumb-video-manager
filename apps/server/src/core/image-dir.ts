import { mkdirSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { JobQueue, Paths } from './contracts.ts';
import { HttpError } from './errors.ts';

export const IMAGE_KINDS = ['covers', 'sprites', 'faces'] as const;

/** 사용자가 고른 저장 폴더에 두는 표시 파일. 어느 데이터 폴더의 이미지인지 적는다. */
export const MARKER = '.tvm-images';

const samePath = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export const isDefaultImageDir = ({ dataDir, imagesDir }: Paths): boolean => samePath(dataDir, imagesDir);

export function makeImageDirs(root: string): void {
  for (const kind of IMAGE_KINDS) mkdirSync(join(root, kind), { recursive: true });
}

export async function hasMarker(root: string, dataDir: string): Promise<boolean> {
  const owner = await readFile(join(root, MARKER), 'utf8').catch(() => null);
  return owner !== null && samePath(owner.trim(), dataDir);
}

/**
 * 이미지 폴더를 쓸 수 있는지 본다. 사용자가 고른 폴더가 없을 때는 만들지 않는다.
 * 드라이브가 분리된 것을 이미지가 모두 사라진 것으로 보고 전부 다시 만들게 되기 때문이다.
 */
export async function imagesAvailable(paths: Paths): Promise<boolean> {
  const root = paths.imagesDir;
  if (isDefaultImageDir(paths)) {
    makeImageDirs(root);
    return true;
  }
  if (!(await hasMarker(root, paths.dataDir))) return false;
  const dirs = await Promise.all(IMAGE_KINDS.map((kind) => stat(join(root, kind)).catch(() => null)));
  return dirs.every((dir) => dir?.isDirectory());
}

export async function requireImages(paths: Paths): Promise<void> {
  if (await imagesAvailable(paths)) return;
  throw new HttpError(503, `이미지 저장 폴더를 사용할 수 없습니다. 드라이브 연결을 확인하거나 설정에서 저장 위치를 바꾸세요. (${paths.imagesDir})`);
}

/** 옮기는 동안 바꾼 이미지가 빠지지 않게, 작업 대기열을 거치지 않는 변경은 막는다. */
export function requireNotMoving(jobs: JobQueue): void {
  if (jobs.list().some((job) => job.type === 'images' && (job.status === 'running' || job.status === 'queued'))) {
    throw new HttpError(409, '이미지 저장 위치를 옮기는 중입니다. 끝난 뒤에 다시 시도하세요.');
  }
}
