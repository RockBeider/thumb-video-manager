import { randomUUID } from 'node:crypto';
import { rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import type { SpriteInfo } from '@tvm/shared';
import type { Frame } from '../../core/contracts.ts';
import { HttpError } from '../../core/errors.ts';

export const COVER_MAX_SIZE = 1280;
const SPRITE_COLS = 10;
const UPLOAD_FORMATS = new Set(['jpeg', 'png', 'webp']);

const raw = ({ width, height }: { width: number; height: number }) => ({ raw: { width, height, channels: 3 as const } });

/** 장면들을 왼쪽 위부터 차례로 이어 붙인다. */
export async function encodeSprite(frames: Frame[]): Promise<{ image: Buffer; info: SpriteInfo }> {
  const { width: tileWidth, height: tileHeight } = frames[0]!;
  const rows = Math.ceil(frames.length / SPRITE_COLS);
  const width = tileWidth * SPRITE_COLS;
  const height = tileHeight * rows;
  const canvas = Buffer.alloc(width * height * 3);

  for (const [i, frame] of frames.entries()) {
    // 중간에 해상도가 바뀌는 영상은 첫 장면 크기에 맞춘다.
    const sameSize = frame.width === tileWidth && frame.height === tileHeight;
    const tile = sameSize
      ? frame.data
      : await sharp(frame.data, raw(frame)).resize(tileWidth, tileHeight, { fit: 'fill' }).raw().toBuffer();
    const left = (i % SPRITE_COLS) * tileWidth * 3;
    const top = Math.floor(i / SPRITE_COLS) * tileHeight;
    for (let y = 0; y < tileHeight; y++) {
      const from = y * tileWidth * 3;
      tile.copy(canvas, (top + y) * width * 3 + left, from, from + tileWidth * 3);
    }
  }

  return {
    image: await sharp(canvas, raw({ width, height })).jpeg({ quality: 75 }).toBuffer(),
    info: { cols: SPRITE_COLS, rows, count: frames.length, tileWidth, tileHeight, timesSec: frames.map((f) => f.timeSec) },
  };
}

export const encodeFrame = (frame: Frame): Promise<Buffer> => sharp(frame.data, raw(frame)).jpeg({ quality: 85 }).toBuffer();

/** 올린 이미지를 그대로 저장하지 않고 다시 인코딩한다. */
export async function encodeUpload(body: Buffer): Promise<Buffer> {
  try {
    const image = sharp(body);
    const { format } = await image.metadata();
    if (!UPLOAD_FORMATS.has(format)) throw new Error(`지원하지 않는 형식: ${format}`);
    return await image
      .autoOrient()
      .resize(COVER_MAX_SIZE, COVER_MAX_SIZE, { fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#fff' })
      .jpeg({ quality: 85 })
      .toBuffer();
  } catch {
    throw new HttpError(400, '이미지를 읽을 수 없습니다. JPEG, PNG, WebP 파일인지 확인하세요.');
  }
}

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
