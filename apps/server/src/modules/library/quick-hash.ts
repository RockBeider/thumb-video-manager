import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';

const CHUNK = 64 * 1024;

/** 크기와 앞, 가운데, 뒤 64KB로 만든 해시. 큰 영상도 몇 번만 읽어 이동한 파일과 중복 후보를 빠르게 찾는다. */
export async function quickHash(path: string, size: number): Promise<string> {
  const hash = createHash('sha256').update(`${size}:`);
  const file = await open(path, 'r');
  try {
    const offsets = size <= CHUNK * 3 ? [0, CHUNK, CHUNK * 2] : [0, Math.floor((size - CHUNK) / 2), size - CHUNK];
    const buffer = Buffer.alloc(CHUNK);
    for (const offset of offsets) {
      const { bytesRead } = await file.read(buffer, 0, CHUNK, offset);
      hash.update(buffer.subarray(0, bytesRead));
    }
  } finally {
    await file.close();
  }
  return hash.digest('hex').slice(0, 32);
}
