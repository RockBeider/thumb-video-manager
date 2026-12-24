import { API, type DuplicateKind, type GroupFilter } from '@tvm/shared';
import type { RegisterModule } from '../../core/contracts.ts';
import { groupIdSchema } from '../../core/groups.ts';
import { ignoreDuplicateGroup, listDuplicates, runDedupe } from './service.ts';

export { createFrameHasher } from './phash.ts';

const idParams = { type: 'object', properties: { id: { type: 'integer' } }, required: ['id'] } as const;

export const registerDedupe: RegisterModule = (app, deps) => {
  app.post(API.dedupe, () =>
    deps.jobs.enqueue('dedupe', '중복 검사', (ctx) => runDedupe(deps, ctx), 'dedupe'),
  );

  app.get<{ Querystring: { kind?: DuplicateKind; groupId?: GroupFilter; offset?: number; limit?: number } }>(
    API.duplicates,
    {
      schema: {
        querystring: {
          type: 'object',
          properties: {
            kind: { enum: ['exact', 'similar'] },
            groupId: groupIdSchema,
            offset: { type: 'integer', minimum: 0, default: 0 },
            limit: { type: 'integer', minimum: 1, maximum: 500, default: 100 },
          },
        },
      },
    },
    (request) => listDuplicates(deps, request.query),
  );

  app.post<{ Params: { id: number } }>(
    '/api/duplicates/:id/ignore',
    { schema: { params: idParams } },
    (request) => {
      ignoreDuplicateGroup(deps, request.params.id);
      return { ok: true };
    },
  );
};
