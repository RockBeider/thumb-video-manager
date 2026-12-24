import { randomUUID } from 'node:crypto';
import { rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/** 임시 이름으로 쓴 뒤 이름을 바꾼다. 전송 중인 파일을 덮어쓰지 않도록 매번 새 이름을 쓴다. */
export async function saveImage(dir: string, videoId: number, image: Buffer): Promise<string> {
  const name = `${videoId}-${randomUUID()}.jpg`;
  const temp = join(dir, `${name}.tmp`);
  try {
    await writeFile(temp, image);
    await rename(temp, join(dir, name));
  } catch (error) {
    await removeImage(dir, `${name}.tmp`);
    throw error;
  }
  return name;
}

export async function removeImage(dir: string, name: string | null | undefined): Promise<void> {
  if (name) await rm(join(dir, name), { force: true, maxRetries: 3 }).catch(() => {});
}
