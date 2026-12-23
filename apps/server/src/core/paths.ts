import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Paths } from './contracts.ts';

export function defaultDataDir(): string {
  if (process.env.TVM_DATA_DIR) return resolve(process.env.TVM_DATA_DIR);
  return join(process.env.LOCALAPPDATA ?? join(homedir(), '.local', 'share'), 'thumb-video-manager');
}

export function createPaths(dataDir: string): Paths {
  const paths = {
    dataDir,
    dbFile: join(dataDir, 'library.sqlite'),
    coversDir: join(dataDir, 'covers'),
    spritesDir: join(dataDir, 'sprites'),
  };
  mkdirSync(paths.coversDir, { recursive: true });
  mkdirSync(paths.spritesDir, { recursive: true });
  return paths;
}
