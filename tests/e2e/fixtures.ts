import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, parse } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp, type AppOptions } from '../../apps/server/src/app.ts';

export const ENCODE = ['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p'];

/** 임시 폴더에 서버를 띄운다. 실제 데이터 폴더와 영상은 쓰지 않는다. */
export async function startServer(overrides: AppOptions['overrides'] = {}) {
  // 휴지통 기능은 연결 경로와 짧은 이름을 받지 않으므로 실제 경로를 쓴다.
  const root = mkdtempSync(join(realpathSync.native(tmpdir()), 'tvm-e2e-'));
  const videosDir = join(root, 'videos');
  mkdirSync(videosDir);
  const { app, deps } = await createApp({ dataDir: join(root, 'data'), overrides });
  await app.listen({ host: '127.0.0.1', port: 0 });
  const url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;

  return {
    root,
    videosDir,
    url,
    deps,
    async get<T>(path: string): Promise<T> {
      const response = await fetch(url + path);
      if (!response.ok) throw new Error(`${response.status} ${path}`);
      return (await response.json()) as T;
    },
    ffmpeg: (...args: string[]) => deps.ffmpeg.run('ffmpeg', ['-v', 'error', '-y', ...args]),
    async close() {
      await app.close();
      rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
    },
  };
}

export type Server = Awaited<ReturnType<typeof startServer>>;

function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 장면이 바뀌는 영상을 만든다. seed가 같으면 항상 같은 영상이 나온다. */
export async function makeScenes(server: Server, name: string, { seed, seconds, size = '640x360' }: { seed: number; seconds: number; size?: string }) {
  const next = random(seed);
  const inputs: string[] = [];
  let count = 0;
  for (let at = 0; at < seconds; count++) {
    const duration = Math.min(seconds - at, 2 + Math.floor(next() * 4));
    // gradients는 seed를 줘도 색을 무작위로 고르므로 색을 직접 지정한다.
    const colors = Array.from({ length: 4 }, (_, i) => `c${i}=0x${Math.floor(next() * 0xffffff).toString(16).padStart(6, '0')}`);
    const type = ['linear', 'radial', 'circular', 'spiral'][count % 4];
    inputs.push('-f', 'lavfi', '-i', `gradients=s=${size}:r=25:d=${duration}:seed=${seed * 1000 + count}:n=4:type=${type}:speed=0.01:${colors.join(':')}`);
    at += duration;
  }
  const file = join(server.videosDir, name);
  const streams = Array.from({ length: count }, (_, i) => `[${i}:v]`).join('');
  await server.ffmpeg(...inputs, '-filter_complex', `${streams}concat=n=${count}:v=1[out]`, '-map', '[out]', ...ENCODE, file);
  return file;
}

interface BinItem {
  /** 휴지통에 들어가기 전의 전체 경로 */
  path: string;
  files: string[];
}

/** 원래 위치가 root 아래였던 휴지통 항목만 찾는다. */
export async function recycledFrom(root: string): Promise<BinItem[]> {
  const bin = join(parse(root).root, '$Recycle.Bin');
  const prefix = `${root}\\`.toLowerCase();
  const items: BinItem[] = [];
  for (const user of await readdir(bin)) {
    // 다른 사용자의 휴지통은 읽을 수 없다.
    const names = await readdir(join(bin, user)).catch(() => []);
    for (const name of names) {
      if (!name.startsWith('$I')) continue;
      const info = await readFile(join(bin, user, name)).catch(() => null);
      // Windows 10 이후 형식(버전 2): 24바이트 뒤에 글자 수, 그 뒤에 UTF-16 경로가 있다.
      if (!info || info.length < 28 || info.readBigInt64LE(0) !== 2n) continue;
      const path = info.toString('utf16le', 28, 28 + info.readUInt32LE(24) * 2).replace(/\0+$/, '');
      if (!path.toLowerCase().startsWith(prefix)) continue;
      items.push({ path, files: [name, name.replace('$I', '$R')].map((file) => join(bin, user, file)) });
    }
  }
  return items;
}

/** 이번 시험이 휴지통에 넣은 항목만 지운다. */
export async function emptyRecycled(root: string): Promise<void> {
  for (const { files } of await recycledFrom(root)) {
    for (const file of files) await rm(file, { force: true });
  }
}
