import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { FastifyReply } from 'fastify';
import { API, type CoverCandidate, type VideoAssets } from '@tvm/shared';
import type { RegisterModule } from '../../core/contracts.ts';
import { HttpError } from '../../core/errors.ts';
import { createAssetStore } from './assets.ts';
import { coverSize, generateAssets, type GenerateOptions } from './generate.ts';
import { encodeFrame, encodeUpload } from './images.ts';

export { createFrameExtractor } from './extract.ts';

const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
const idParams = { type: 'object', properties: { id: { type: 'integer' } }, required: ['id'] } as const;
type IdParams = { Params: { id: number } };

export const registerMedia: RegisterModule = (app, deps) => {
  const { jobs, paths, videos } = deps;
  const assets = createAssetStore(deps);

  const requireVideo = (id: number) => {
    const video = videos.get(id);
    if (!video) throw new HttpError(404, '영상을 찾을 수 없습니다.');
    return video;
  };
  const currentAssets = (id: number): VideoAssets => requireVideo(id).assets!;
  const sendImage = async (reply: FastifyReply, dir: string, name: string | null | undefined) => {
    const image = name ? await readFile(join(dir, name)).catch(() => null) : null;
    if (!image) throw new HttpError(404, '이미지가 아직 없습니다.');
    return reply.type('image/jpeg').header('Cache-Control', 'private, max-age=31536000, immutable').send(image);
  };

  let started = 0;
  app.post<{ Body: GenerateOptions | null }>(
    API.generate,
    {
      schema: {
        body: {
          type: ['object', 'null'],
          properties: { videoIds: { type: 'array', items: { type: 'integer' } }, force: { type: 'boolean' } },
        },
      },
    },
    (request) => {
      const { videoIds, force = false } = request.body ?? {};
      const ids = videoIds && [...new Set(videoIds)].sort((a, b) => a - b);
      const [only] = ids?.length === 1 ? videos.getMany(ids) : [];
      const label = `커버와 스프라이트 만들기${only ? `: ${only.fileName}` : ids ? ` (영상 ${ids.length}개)` : ''}`;
      // 이미 실행 중인 작업은 대상을 정한 뒤라 새로 스캔한 영상을 놓친다. 그래서 대기 중인 작업하고만 합친다.
      // force는 같은 영상을 두 번 만들 뿐이므로 실행 중인 작업과도 합친다.
      const key = `generate:${ids?.join(',') ?? 'all'}:${force ? 'force' : started}`;
      return jobs.enqueue(
        'generate',
        label,
        (ctx) => {
          started++;
          return generateAssets(deps, assets, { videoIds: ids, force }, ctx);
        },
        key,
      );
    },
  );

  app.get<IdParams>('/api/videos/:id/cover', { schema: { params: idParams } }, (request, reply) =>
    sendImage(reply, paths.coversDir, assets.get(request.params.id)?.cover_file),
  );
  app.get<IdParams>('/api/videos/:id/sprite', { schema: { params: idParams } }, (request, reply) =>
    sendImage(reply, paths.spritesDir, assets.get(request.params.id)?.sprite_file),
  );
  app.get<IdParams>('/api/videos/:id/cover-candidates', { schema: { params: idParams } }, (request): CoverCandidate[] => {
    const { id } = requireVideo(request.params.id);
    return JSON.parse(assets.get(id)?.cover_candidates ?? '[]') as CoverCandidate[];
  });

  app.post<IdParams & { Body: { timeSec: number } }>(
    '/api/videos/:id/cover',
    {
      schema: {
        params: idParams,
        body: { type: 'object', properties: { timeSec: { type: 'number', minimum: 0 } }, required: ['timeSec'] },
      },
    },
    async (request) => {
      const video = requireVideo(request.params.id);
      const { timeSec } = request.body;
      if (video.durationSec !== null && timeSec > video.durationSec) throw new HttpError(400, '영상 길이를 벗어난 시각입니다.');
      const [frame] = await deps.frames.extractAt(video, [timeSec], { size: coverSize(video) });
      if (!frame) throw new HttpError(422, '이 시각의 장면을 읽을 수 없습니다. 다른 장면을 고르세요.');
      const image = await encodeFrame(frame);
      requireVideo(video.id);
      await assets.saveCover(video.id, image, 'frame', timeSec);
      return currentAssets(video.id);
    },
  );

  // 이미지 본문 해석과 오류 문구가 다른 모듈의 라우트에 영향을 주지 않도록 범위를 나눈다.
  app.register(async (scope) => {
    scope.addContentTypeParser(['image/jpeg', 'image/png', 'image/webp'], { parseAs: 'buffer' }, (_request, body, done) => done(null, body));
    scope.setErrorHandler((error: Error & { code?: string }) => {
      if (error.code === 'FST_ERR_CTP_BODY_TOO_LARGE') throw new HttpError(413, '이미지는 20MB까지 올릴 수 있습니다.');
      if (error.code === 'FST_ERR_CTP_INVALID_MEDIA_TYPE') throw new HttpError(415, 'JPEG, PNG, WebP 이미지만 올릴 수 있습니다.');
      throw error;
    });
    scope.put<IdParams>('/api/videos/:id/cover', { schema: { params: idParams }, bodyLimit: MAX_UPLOAD_BYTES }, async (request) => {
      const { id } = requireVideo(request.params.id);
      // JSON과 텍스트는 기본 파서가 받아들이므로 여기서 걸러낸다.
      if (!Buffer.isBuffer(request.body)) throw new HttpError(415, 'JPEG, PNG, WebP 이미지만 올릴 수 있습니다.');
      const image = await encodeUpload(request.body);
      requireVideo(id);
      await assets.saveCover(id, image, 'upload', null);
      return currentAssets(id);
    });
  });
};
