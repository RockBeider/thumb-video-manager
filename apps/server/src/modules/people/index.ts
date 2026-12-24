import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { API } from '@tvm/shared';
import type { RegisterModule } from '../../core/contracts.ts';
import { HttpError } from '../../core/errors.ts';
import { groupIdSchema } from '../../core/groups.ts';
import { analyzePeople, type AnalyzeOptions } from './analyze.ts';
import { deleteFaceData, getPerson, getVideoPeople, listPeople, setExclusions } from './service.ts';
import { createFaceStore } from './store.ts';

export { createFaceEngine } from './engine.ts';

const idParams = { type: 'object', properties: { id: { type: 'integer' } }, required: ['id'] } as const;
const videoIdList = { type: 'array', items: { type: 'integer' } } as const;
type IdParams = { Params: { id: number } };

export const registerPeople: RegisterModule = (app, deps) => {
  const { db, jobs, paths } = deps;
  const store = createFaceStore(deps);

  let started = 0;
  app.post<{ Body: AnalyzeOptions | null }>(
    API.analyzePeople,
    {
      schema: {
        body: { type: ['object', 'null'], properties: { videoIds: videoIdList, groupId: groupIdSchema, force: { type: 'boolean' } } },
      },
    },
    (request) => {
      const { videoIds, groupId, force = false } = request.body ?? {};
      const ids = videoIds && [...new Set(videoIds)].sort((a, b) => a - b);
      // 이미 실행 중인 작업은 대상을 정한 뒤라 새로 스캔한 영상을 놓친다. 그래서 대기 중인 작업하고만 합친다.
      const key = `faces:${ids?.join() ?? 'all'}:${groupId ?? ''}:${force}:${started}`;
      return jobs.enqueue(
        'faces',
        `인물 분석${ids ? ` (영상 ${ids.length}개)` : ''}`,
        (ctx) => {
          started++;
          return analyzePeople(deps, store, { videoIds: ids, groupId, force }, ctx);
        },
        key,
      );
    },
  );

  app.get(API.people, () => listPeople(deps));
  app.get<IdParams>('/api/people/:id', { schema: { params: idParams } }, (request) => getPerson(deps, request.params.id));
  app.get<IdParams>('/api/videos/:id/people', { schema: { params: idParams } }, (request) => getVideoPeople(deps, request.params.id));

  app.get<IdParams>('/api/videos/:id/faces', { schema: { params: idParams } }, async (request, reply) => {
    const scan = db.prepare('SELECT sheet_file FROM face_scans WHERE video_id = ?').get(request.params.id);
    const image = scan?.sheet_file ? await readFile(join(paths.facesDir, scan.sheet_file as string)).catch(() => null) : null;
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
};
