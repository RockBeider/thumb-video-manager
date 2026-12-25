import { readdirSync } from 'node:fs';
import { copyFile, mkdir, readdir, rm, rmdir, stat, statfs, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import type { ImageLocation, Job } from '@tvm/shared';
import type { CoreDeps, JobContext } from '../../core/contracts.ts';
import { HttpError } from '../../core/errors.ts';
import { hasMarker, IMAGE_KINDS, imagesAvailable, isDefaultImageDir, makeImageDirs, MARKER, requireNotMoving } from '../../core/image-dir.ts';
import { containsPath } from '../../core/paths.ts';

const FOLDER_NAME = 'thumb-video-manager';
const COPY_AT_ONCE = 8;
/** 옮기는 동안 다른 프로그램이 쓸 수 있으므로 조금 넉넉하게 본다. */
const SPARE_BYTES = 64 * 1024 * 1024;

/** 고른 폴더에서 실제로 쓸 폴더를 정한다. 빈 값은 데이터 폴더다. 사용자의 다른 파일과 섞이지 않게 전용 폴더를 쓴다. */
async function resolveTarget({ paths }: CoreDeps, input: string): Promise<string> {
  if (!input) return paths.dataDir;
  if (!isAbsolute(input)) throw new HttpError(400, '저장할 폴더의 전체 경로를 입력하세요.');
  const chosen = resolve(input);
  if (!(await stat(chosen).catch(() => null))?.isDirectory()) throw new HttpError(400, '저장할 폴더를 찾을 수 없습니다. 폴더를 먼저 만드세요.');
  const target = basename(chosen).toLowerCase() === FOLDER_NAME ? chosen : join(chosen, FOLDER_NAME);
  return target.toLowerCase() === paths.dataDir.toLowerCase() ? paths.dataDir : target;
}

async function checkTarget({ paths }: CoreDeps, target: string): Promise<void> {
  const current = paths.imagesDir;
  if (target.toLowerCase() === current.toLowerCase()) throw new HttpError(400, '이미 이 위치에 저장하고 있습니다.');
  if (target === paths.dataDir) return;
  if (containsPath(dirname(process.execPath), target)) throw new HttpError(400, '앱이 설치된 폴더는 앱을 제거하면 지워집니다. 다른 폴더를 고르세요.');
  // 겹치면 옮긴 뒤 이전 이미지를 지울 때 새 이미지까지 지울 수 있다.
  if (containsPath(paths.dataDir, target) || containsPath(current, target) || containsPath(target, current)) {
    throw new HttpError(400, '현재 저장 폴더와 겹치지 않는 폴더를 고르세요.');
  }
  const files = await readdir(target).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return [];
    throw new HttpError(400, `저장할 폴더를 읽을 수 없습니다. (${target})`);
  });
  if (files.length && !(await hasMarker(target, paths.dataDir))) {
    throw new HttpError(409, `이 폴더에는 이미 다른 파일이 있습니다. 다른 폴더를 고르세요. (${target})`);
  }
}

const readFreeBytes = async (dir: string) => {
  const { bavail, bsize } = await statfs(dir);
  return bavail * bsize;
};

export async function moveImages(deps: CoreDeps, body: ImageLocation, freeBytes = readFreeBytes): Promise<Job> {
  const { jobs, paths } = deps;
  requireNotMoving(jobs);
  const target = await resolveTarget(deps, body.path.trim());
  await checkTarget(deps, target);
  if (!body.abandon && !(await imagesAvailable(paths))) {
    throw new HttpError(409, `지금 저장 폴더를 사용할 수 없어 이미지를 옮길 수 없습니다. (${paths.imagesDir})`);
  }
  return jobs.enqueue('images', '이미지 저장 위치 옮기기', (ctx) => run(deps, target, !!body.abandon, freeBytes, ctx), 'images');
}

type Files = Map<string, string>;

const isImage = (name: string) => name.endsWith('.jpg');

/** 종류/이름으로 센다. 쓰다 만 임시 파일은 옮기지 않는다. */
async function listImages(root: string): Promise<Files> {
  const lists = await Promise.all(IMAGE_KINDS.map(async (kind) => (await readdir(join(root, kind))).filter(isImage).map((name) => join(kind, name))));
  return new Map(lists.flat().map((file) => [file, join(root, file)]));
}

function sameFiles(a: string, b: string): boolean {
  return IMAGE_KINDS.every((kind) => {
    const [left, right] = [a, b].map((root) => readdirSync(join(root, kind)).filter(isImage).sort().join('/'));
    return left === right;
  });
}

async function eachFile(files: Iterable<string>, run: (file: string) => Promise<void>): Promise<void> {
  const queue = [...files];
  // 하나가 실패해도 나머지 복사가 끝난 뒤에 정리하도록 모두 기다린다.
  const results = await Promise.allSettled(
    Array.from({ length: COPY_AT_ONCE }, async () => {
      for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
        try {
          await run(file);
        } catch (error) {
          queue.length = 0;
          throw error;
        }
      }
    }),
  );
  for (const result of results) if (result.status === 'rejected') throw result.reason;
}

async function removeRoot(root: string, files: Iterable<string>): Promise<number> {
  let failed = 0;
  await eachFile(files, async (file) => {
    await rm(join(root, file), { force: true, maxRetries: 3 }).catch(() => failed++);
  });
  return failed;
}

/** 앱이 만든 빈 폴더와 표시 파일만 지운다. 다른 파일이 있으면 폴더는 남는다. */
async function removeEmptyRoot(root: string): Promise<void> {
  for (const kind of IMAGE_KINDS) await rmdir(join(root, kind)).catch(() => {});
  const rest = await readdir(root).catch(() => []);
  if (rest.length === 1 && rest[0] === MARKER) {
    await rm(join(root, MARKER), { force: true }).catch(() => {});
    await rmdir(root).catch(() => {});
  }
}

async function run(deps: CoreDeps, target: string, abandon: boolean, freeBytes: typeof readFreeBytes, { signal, progress }: JobContext): Promise<void> {
  const { paths, settings } = deps;
  const { dataDir } = paths;
  const source = paths.imagesDir;
  const toDefault = target === dataDir;
  // 대기하는 동안 상태가 바뀌었을 수 있다.
  await checkTarget(deps, target);
  const available = await imagesAvailable(paths);
  if (!available && !abandon) throw new Error(`저장 폴더를 사용할 수 없습니다. (${source})`);

  const copied = new Set<string>();
  const switchTo = () => settings.update({ imageDir: toDefault ? '' : target });
  try {
    try {
      await mkdir(target, { recursive: true });
      if (!toDefault) await writeFile(join(target, MARKER), dataDir);
      makeImageDirs(target);
    } catch {
      throw new Error(`저장할 폴더에 쓸 수 없습니다. (${target})`);
    }
    if (!available) {
      switchTo();
      progress({ message: '저장 위치를 바꿨습니다. 이전 이미지는 옮기지 않았습니다.' });
      return;
    }

    let files = await listImages(source);
    let bytes = 0;
    await eachFile(files.keys(), async (file) => { bytes += (await stat(files.get(file)!)).size; });
    if ((await freeBytes(target)) < bytes + SPARE_BYTES) throw new Error(`저장할 드라이브에 공간이 부족합니다. ${Math.ceil(bytes / 1024 / 1024)}MB가 필요합니다.`);

    progress({ processed: 0, total: files.size, message: '이미지를 복사하는 중' });
    for (;;) {
      signal.throwIfAborted();
      await eachFile([...files.keys()].filter((file) => !copied.has(file)), async (file) => {
        signal.throwIfAborted();
        const from = files.get(file)!;
        try {
          copied.add(file);
          await copyFile(from, join(target, file));
          const [before, after] = await Promise.all([stat(from), stat(join(target, file))]);
          if (before.size !== after.size) throw new Error(`복사한 파일의 크기가 다릅니다. (${file})`);
          progress({ processed: Math.min(copied.size, files.size) });
        } catch (error) {
          // 옮기는 동안 영상 기록이나 얼굴을 지우면 원본이 없어진다. 아래에서 다시 맞춘다.
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || (await stat(from).catch(() => null))) throw error;
        }
      });
      // 그사이 지운 이미지는 새 폴더에서도 지운다. 이전에 옮기다 남은 파일도 여기서 없어진다.
      files = await listImages(source);
      const extra = [...(await listImages(target)).keys()].filter((file) => !files.has(file));
      await removeRoot(target, extra);
      for (const file of extra) copied.delete(file);
      if (sameFiles(source, target)) {
        signal.throwIfAborted();
        switchTo();
        break;
      }
      for (const file of copied) if (!(await stat(join(target, file)).catch(() => null))) copied.delete(file);
    }
  } catch (error) {
    await removeRoot(target, copied);
    if (!toDefault) await removeEmptyRoot(target);
    throw error;
  }

  // 여기부터는 새 위치를 쓴다. 이전 파일을 지우지 못해도 옮기기는 끝난 것이다.
  const failed = await removeRoot(source, copied);
  if (source !== dataDir) await removeEmptyRoot(source);
  progress({ message: failed ? `옮겼지만 이전 이미지 ${failed}개를 지우지 못했습니다. (${source})` : `이미지 ${copied.size}개를 옮겼습니다.` });
}

export const imageStatus = async (deps: CoreDeps) => ({
  imageDir: deps.paths.imagesDir,
  imageDirIsDefault: isDefaultImageDir(deps.paths),
  imagesAvailable: await imagesAvailable(deps.paths),
});
