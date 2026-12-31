import type { FastifyInstance } from 'fastify';
import sharp, { type Sharp } from 'sharp';
import type { Frame } from './contracts.ts';
import { HttpError } from './errors.ts';

export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
const UPLOAD_FORMATS = new Set(['jpeg', 'png', 'webp']);
const WRONG_TYPE = 'JPEG, PNG, WebP 이미지만 올릴 수 있습니다.';
/** 찾는 데 쓸 이미지의 긴 변. 작은 얼굴도 알아볼 수 있으면서 메모리를 많이 쓰지 않는 크기다. */
const DECODE_MAX_SIZE = 1920;

/**
 * 이미지 본문을 받는 라우트를 등록한다.
 * 본문 해석과 오류 문구가 다른 라우트에 영향을 주지 않도록 범위를 나눈다.
 */
export function registerImageRoutes(app: FastifyInstance, register: (scope: FastifyInstance) => void): void {
  app.register(async (scope) => {
    scope.addContentTypeParser(['image/jpeg', 'image/png', 'image/webp'], { parseAs: 'buffer' }, (_request, body, done) => done(null, body));
    scope.setErrorHandler((error: Error & { code?: string }) => {
      if (error.code === 'FST_ERR_CTP_BODY_TOO_LARGE') throw new HttpError(413, '이미지는 20MB까지 올릴 수 있습니다.');
      if (error.code === 'FST_ERR_CTP_INVALID_MEDIA_TYPE') throw new HttpError(415, WRONG_TYPE);
      throw error;
    });
    register(scope);
  });
}

/** JSON과 텍스트는 기본 파서가 받아들이므로 여기서 걸러낸다. */
export function requireImageBody(body: unknown): Buffer {
  if (!Buffer.isBuffer(body)) throw new HttpError(415, WRONG_TYPE);
  return body;
}

/** 회전 정보를 반영하고 투명한 부분을 흰색으로 채워 긴 변을 maxSize 이하로 줄인 이미지를 use에 넘긴다. */
export async function readUpload<T>(body: Buffer, maxSize: number, use: (image: Sharp) => Promise<T>): Promise<T> {
  try {
    const image = sharp(body);
    const { format } = await image.metadata();
    if (!UPLOAD_FORMATS.has(format)) throw new Error(`지원하지 않는 형식: ${format}`);
    return await use(image.autoOrient().resize(maxSize, maxSize, { fit: 'inside', withoutEnlargement: true }).flatten({ background: '#fff' }));
  } catch {
    throw new HttpError(400, '이미지를 읽을 수 없습니다. JPEG, PNG, WebP 파일인지 확인하세요.');
  }
}

/** 올린 이미지를 영상 장면과 같은 형식으로 푼다. 디스크에 저장하지 않는다. */
export function decodeUpload(body: Buffer): Promise<Frame> {
  return readUpload(body, DECODE_MAX_SIZE, async (image) => {
    // 흑백 이미지도 3채널로 맞춘다.
    const { data, info } = await image.toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
    if (info.channels !== 3) throw new Error(`채널 수: ${info.channels}`);
    return { timeSec: 0, width: info.width, height: info.height, data };
  });
}
