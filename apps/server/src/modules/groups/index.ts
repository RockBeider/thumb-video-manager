import { API, type VideoGroup } from '@tvm/shared';
import type { RegisterModule } from '../../core/contracts.ts';
import { HttpError } from '../../core/errors.ts';
import { GROUP_STATE } from '../../core/groups.ts';
import { folderTree } from './folder-tree.ts';
import { createGroup, getGroup, listGroups, removeGroup, renameGroup, setGroupFolder, setGroupVideos } from './service.ts';

const idParams = { type: 'object', properties: { id: { type: 'integer' } }, required: ['id'] } as const;
const nameBody = { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] } as const;

export const registerGroups: RegisterModule = (app, deps) => {
  const { db, videos } = deps;

  app.get(API.groups, () => listGroups(db));
  app.get(API.folderTree, () => folderTree(db));

  app.post<{ Body: { name: string } }>(API.groups, { schema: { body: nameBody } }, (request, reply) =>
    reply.status(201).send(createGroup(db, request.body.name)),
  );

  app.patch<{ Params: { id: number }; Body: { name: string } }>(
    '/api/groups/:id',
    { schema: { params: idParams, body: nameBody } },
    (request) => renameGroup(db, request.params.id, request.body.name),
  );

  app.delete<{ Params: { id: number } }>('/api/groups/:id', { schema: { params: idParams } }, (request) => {
    removeGroup(db, request.params.id);
    return { ok: true };
  });

  app.post<{ Params: { id: number }; Body: { path: string; included: boolean } }>(
    '/api/groups/:id/folders',
    {
      schema: {
        params: idParams,
        body: {
          type: 'object',
          properties: { path: { type: 'string', minLength: 1 }, included: { type: 'boolean' } },
          required: ['path', 'included'],
        },
      },
    },
    (request) => {
      setGroupFolder(db, request.params.id, request.body.path, request.body.included);
      return getGroup(db, request.params.id);
    },
  );

  app.post<{ Params: { id: number }; Body: { videoIds: number[]; included: boolean } }>(
    '/api/groups/:id/videos',
    {
      schema: {
        params: idParams,
        body: {
          type: 'object',
          properties: { videoIds: { type: 'array', items: { type: 'integer' }, minItems: 1 }, included: { type: 'boolean' } },
          required: ['videoIds', 'included'],
        },
      },
    },
    (request) => ({ changed: setGroupVideos(db, request.params.id, request.body.videoIds, request.body.included) }),
  );

  app.get<{ Params: { id: number } }>('/api/videos/:id/groups', { schema: { params: idParams } }, (request) => {
    if (!videos.get(request.params.id)) throw new HttpError(404, '영상을 찾을 수 없습니다.');
    return db
      .prepare(`SELECT g.id, g.name, ${GROUP_STATE} AS state FROM video_groups g JOIN videos v ON v.id = ? ORDER BY g.name COLLATE NOCASE`)
      .all(request.params.id) as unknown as VideoGroup[];
  });
};
