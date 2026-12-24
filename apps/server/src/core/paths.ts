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

export function createPaths(dataDir: string): Paths {
  const paths = {
    dataDir,
    dbFile: join(dataDir, 'library.sqlite'),
    coversDir: join(dataDir, 'covers'),
    spritesDir: join(dataDir, 'sprites'),
    facesDir: join(dataDir, 'faces'),
    modelsDir: join(dataDir, 'models'),
  };
  mkdirSync(paths.coversDir, { recursive: true });
  mkdirSync(paths.spritesDir, { recursive: true });
  mkdirSync(paths.facesDir, { recursive: true });
  return paths;
}
