import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import { API, FACE_SHEET, type PersonTag, type SuggestionKind } from '@tvm/shared';
import type { AppDeps, PeopleAnalyzer, PeopleAnalyzeOptions, RegisterModule } from '../../core/contracts.ts';
import { HttpError } from '../../core/errors.ts';
import { groupIdSchema } from '../../core/groups.ts';
import { decodeUpload, MAX_UPLOAD_BYTES, registerImageRoutes, requireImageBody } from '../../core/image-upload.ts';
import { analyzePeople, type AnalyzeOptions } from './analyze.ts';
import { excludeFaces, markDistinct, mergePeople, moveTracks, tagPerson, untagPerson, updatePerson, type PersonPatch } from './edit.ts';
import { searchPeople } from './image-search.ts';
import { deleteFaceData, getPerson, getVideoPeople, listPeople, listSuggestions, readPerson, setExclusions } from './service.ts';
import { createFaceStore } from './store.ts';

export { createFaceEngine } from './engine.ts';

export function createPeopleAnalyzer(deps: Omit<AppDeps, 'people'>): PeopleAnalyzer {
  const store = createFaceStore(deps);
  let started = 0;
  const enqueue = (options: PeopleAnalyzeOptions = {}) => {
    const { videoIds, groupId, force = false } = options;
    const ids = videoIds && [...new Set(videoIds)].sort((a, b) => a - b);
    // 이미 실행 중인 작업은 대상을 정한 뒤라 새로 스캔한 영상을 놓친다. 그래서 대기 중인 작업하고만 합친다.
    const key = `faces:${ids?.join() ?? 'all'}:${groupId ?? ''}:${force}:${started}`;
    return deps.jobs.enqueue(
      'faces',
      `인물 분석${ids ? ` (영상 ${ids.length}개)` : ''}`,
      (ctx) => {
        started++;
        return analyzePeople(deps, store, { videoIds: ids, groupId, force }, ctx);
      },
      key,
    );
  };
  return {
    enqueue,
    enqueueAfterScan(changedIds) {
      if (!changedIds.length) return null;
      const found = deps.db
        .prepare(
          `SELECT 1 FROM videos
           WHERE status = 'ok'
             AND id IN (SELECT value FROM json_each(?))
             AND id NOT IN (SELECT video_id FROM face_excluded_videos)
           LIMIT 1`,
        )
        .get(JSON.stringify(changedIds));
      return found ? enqueue() : null;
    },
  };
}

const idParams = { type: 'object', properties: { id: { type: 'integer' } }, required: ['id'] } as const;
const videoIdList = { type: 'array', items: { type: 'integer' } } as const;
const someIds = { ...videoIdList, minItems: 1 } as const;
type IdParams = { Params: { id: number } };

/** 시트에서 한 칸만 잘라 준다. 없는 칸이면 null */
async function cutTile(sheet: Buffer, tile: number, size: number): Promise<Buffer | null> {
  const [left, top] = [(tile % FACE_SHEET.cols) * size, Math.floor(tile / FACE_SHEET.cols) * size];
  const image = sharp(sheet);
  const { width, height } = await image.metadata();
  if (left + size > width || top + size > height) return null;
  return image.extract({ left, top, width: size, height: size }).jpeg({ quality: 90 }).toBuffer();
}

export const registerPeople: RegisterModule = (app, deps) => {
  const { db, paths } = deps;
  const store = createFaceStore(deps);

  app.post<{ Body: AnalyzeOptions | null }>(
    API.analyzePeople,
    {
      schema: {
        body: { type: ['object', 'null'], properties: { videoIds: videoIdList, groupId: groupIdSchema, force: { type: 'boolean' } } },
      },
    },
    (request) => deps.people.enqueue(request.body ?? {}),
  );

  app.get(API.people, () => listPeople(deps));

  app.get<{ Querystring: { kind: SuggestionKind; limit: number } }>(
    API.peopleSuggestions,
    {
      schema: {
        querystring: {
          type: 'object',
          properties: { kind: { enum: ['bare', 'masked'], default: 'bare' }, limit: { type: 'integer', minimum: 1, maximum: 1000, default: 30 } },
        },
      },
    },
    (request) => listSuggestions(deps, request.query.kind, request.query.limit),
  );

  app.post<{ Body: { a: number; b: number } }>(
    API.peopleDistinct,
    { schema: { body: { type: 'object', properties: { a: { type: 'integer' }, b: { type: 'integer' } }, required: ['a', 'b'] } } },
    (request) => {
      markDistinct(db, request.body.a, request.body.b);
      return { ok: true };
    },
  );

  app.get<IdParams>('/api/people/:id', { schema: { params: idParams } }, (request) => getPerson(deps, request.params.id));

  app.patch<IdParams & { Body: PersonPatch }>(
    '/api/people/:id',
    {
      schema: {
        params: idParams,
        body: { type: 'object', properties: { name: { type: ['string', 'null'] }, coverFaceId: { type: 'integer' } }, minProperties: 1, additionalProperties: false },
      },
    },
    (request) => {
      updatePerson(db, request.params.id, request.body);
      return readPerson(deps, request.params.id);
    },
  );

  app.post<IdParams & { Body: { personIds: number[] } }>(
    '/api/people/:id/merge',
    { schema: { params: idParams, body: { type: 'object', properties: { personIds: someIds }, required: ['personIds'] } } },
    (request) => {
      mergePeople(db, request.params.id, request.body.personIds);
      return readPerson(deps, request.params.id);
    },
  );

  app.post<IdParams & { Body: { trackIds: number[]; targetId: number | null } }>(
    '/api/people/:id/move',
    {
      schema: {
        params: idParams,
        body: { type: 'object', properties: { trackIds: someIds, targetId: { type: ['integer', 'null'] } }, required: ['trackIds', 'targetId'] },
      },
    },
    (request) => readPerson(deps, moveTracks(db, request.params.id, request.body.trackIds, request.body.targetId)),
  );

  app.post<{ Body: { faceIds: number[]; excluded: boolean } }>(
    API.excludeFaces,
    { schema: { body: { type: 'object', properties: { faceIds: someIds, excluded: { type: 'boolean' } }, required: ['faceIds', 'excluded'] } } },
    (request) => ({ changed: excludeFaces(db, request.body.faceIds, request.body.excluded) }),
  );

  app.get<IdParams>('/api/videos/:id/people', { schema: { params: idParams } }, (request) => getVideoPeople(deps, request.params.id));

  app.post<IdParams & { Body: PersonTag }>(
    '/api/videos/:id/people',
    {
      schema: {
        params: idParams,
        body: {
          type: 'object', minProperties: 1, maxProperties: 1, additionalProperties: false,
          properties: { personId: { type: 'integer', minimum: 1 }, name: { type: 'string' } },
        },
      },
    },
    (request) => readPerson(deps, tagPerson(db, request.params.id, request.body)),
  );

  app.delete<{ Params: { id: number; personId: number } }>(
    '/api/videos/:id/people/:personId',
    { schema: { params: { type: 'object', properties: { ...idParams.properties, personId: { type: 'integer' } }, required: ['id', 'personId'] } } },
    (request) => {
      untagPerson(db, request.params.id, request.params.personId);
      return { ok: true };
    },
  );

  app.get<IdParams & { Querystring: { tile?: number } }>('/api/videos/:id/faces', {
    schema: { params: idParams, querystring: { type: 'object', properties: { tile: { type: 'integer', minimum: 0 } } } },
  }, async (request, reply) => {
    const scan = db.prepare('SELECT sheet_file, tile_size FROM face_scans WHERE video_id = ?').get(request.params.id);
    const sheet = scan?.sheet_file ? await readFile(join(paths.facesDir, scan.sheet_file as string)).catch(() => null) : null;
    const { tile } = request.query;
    const image = sheet && tile !== undefined ? await cutTile(sheet, tile, scan!.tile_size as number) : sheet;
    if (!image) throw new HttpError(404, '얼굴 이미지가 없습니다.');
    // 얼굴 데이터를 지운 뒤에도 브라우저에 남지 않도록 캐시에 저장하지 않는다.
    return reply.type('image/jpeg').header('Cache-Control', 'no-store').send(image);
  });

  app.post<{ Body: { videoIds: number[]; excluded: boolean } }>(
    API.peopleExclusions,
    {
      schema: {
        body: { type: 'object', properties: { videoIds: videoIdList, excluded: { type: 'boolean' } }, required: ['videoIds', 'excluded'] },
      },
    },
    async (request) => ({ changed: await setExclusions(deps, store, request.body.videoIds, request.body.excluded) }),
  );

  app.delete(API.peopleData, async () => {
    await deleteFaceData(deps);
    return { ok: true };
  });

  registerImageRoutes(app, (scope) => {
    scope.post(API.searchPeople, { bodyLimit: MAX_UPLOAD_BYTES }, async (request, reply) => {
      // 화면을 떠나면 모델 내려받기도 멈춘다.
      const left = new AbortController();
      reply.raw.once('close', () => left.abort());
      reply.header('Cache-Control', 'no-store');
      return searchPeople(deps, await decodeUpload(requireImageBody(request.body)), left.signal);
    });
  });
};
