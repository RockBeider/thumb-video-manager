import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import type { Paths } from './contracts.ts';

export function defaultDataDir(): string {
  if (process.env.TVM_DATA_DIR) return resolve(process.env.TVM_DATA_DIR);
  return join(process.env.LOCALAPPDATA ?? join(homedir(), '.local', 'share'), 'thumb-video-manager');
}

/** child가 parent와 같거나 그 아래에 있는지 본다. */
export function containsPath(parent: string, child: string): boolean {
  const base = parent.toLowerCase();
  const target = child.toLowerCase();
  return target === base || target.startsWith(base.endsWith(sep) ? base : base + sep);
}

/** imageDir는 사용자가 고른 이미지 폴더를 준다. 비어 있으면 데이터 폴더를 쓴다. */
export function createPaths(dataDir: string, imageDir: () => string): Paths {
  mkdirSync(dataDir, { recursive: true });
  return {
    dataDir,
    dbFile: join(dataDir, 'library.sqlite'),
    modelsDir: join(dataDir, 'models'),
    get imagesDir() {
      return imageDir() || dataDir;
    },
    get coversDir() {
      return join(this.imagesDir, 'covers');
    },
    get spritesDir() {
      return join(this.imagesDir, 'sprites');
    },
    get facesDir() {
      return join(this.imagesDir, 'faces');
    },
  };
}
