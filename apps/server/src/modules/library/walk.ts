import { readdir, stat } from 'node:fs/promises';
import { extname, join } from 'node:path';

export interface FoundFile {
  path: string;
  size: number;
  mtimeMs: number;
}

export interface WalkResult {
  files: FoundFile[];
  /** 읽지 못한 경로. 이 아래의 영상은 사라졌다고 판단하면 안 된다. */
  unreadable: string[];
}

/** 심볼릭 링크와 정션은 순환할 수 있어 따라가지 않는다. root를 읽지 못하면 거부한다. */
export async function walkVideos(root: string, extensions: string[], signal?: AbortSignal): Promise<WalkResult> {
  const wanted = new Set(extensions.map((e) => e.toLowerCase()));
  const result: WalkResult = { files: [], unreadable: [] };
  const pending = [root];
  let dir: string | undefined;
  while ((dir = pending.pop())) {
    signal?.throwIfAborted();
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (error) {
      if (dir === root) throw new Error(`폴더를 읽을 수 없습니다: ${root}`, { cause: error });
      result.unreadable.push(dir);
      continue;
    }
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) pending.push(path);
      else if (entry.isFile() && wanted.has(extname(entry.name).toLowerCase())) {
        try {
          const info = await stat(path);
          result.files.push({ path, size: info.size, mtimeMs: Math.trunc(info.mtimeMs) });
        } catch {
          result.unreadable.push(path);
        }
      }
    }
  }
  return result;
}
