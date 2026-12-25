import { stat } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';
import { API, type Folder, type VideoListQuery, type VideoListResult } from '@tvm/shared';
import type { RegisterModule } from '../../core/contracts.ts';
import { HttpError } from '../../core/errors.ts';
import { removeEmptyPeople, removeOrphanSheets } from '../../core/faces.ts';
import { excludedFilter, groupFilter, groupIdSchema } from '../../core/groups.ts';
import { requireImages } from '../../core/image-dir.ts';
import { personFilter } from '../../core/people.ts';
import { containsPath } from '../../core/paths.ts';
import { VIDEO_SELECT, toVideoItem } from '../../core/videos.ts';
import { scanFolders } from './scan.ts';

const FOLDER_SELECT = `
  SELECT f.id, f.path, f.added_at AS addedAt, f.last_scanned_at AS lastScannedAt,
    (SELECT COUNT(*) FROM videos v WHERE v.folder_id = f.id AND v.status <> 'missing') AS videoCount
  FROM folders f`;

const SORT_COLUMNS = {
  addedAt: 'v.added_at',
  fileName: 'v.file_name COLLATE NOCASE',
  sizeBytes: 'v.size_bytes',
  durationSec: 'v.duration_sec',
} as const;

const idParams = { type: 'object', properties: { id: { type: 'integer' } }, required: ['id'] } as const;

export const registerLibrary: RegisterModule = (app, deps) => {
  const { db, jobs, videos } = deps;
  const listFolders = () => db.prepare(`${FOLDER_SELECT} ORDER BY f.path`).all() as unknown as Folder[];
  const getFolder = (id: number) => db.prepare(`${FOLDER_SELECT} WHERE f.id = ?`).get(id) as unknown as Folder | undefined;

  app.get(API.folders, () => listFolders());

  app.post<{ Body: { path: string } }>(
    API.folders,
    { schema: { body: { type: 'object', properties: { path: { type: 'string', minLength: 1 } }, required: ['path'] } } },
    async (request, reply) => {
      const input = request.body.path.trim();
      if (!isAbsolute(input)) throw new HttpError(400, '전체 경로를 입력하세요.');
      const path = resolve(input);
      const info = await stat(path).catch(() => null);
      if (!info?.isDirectory()) throw new HttpError(400, '폴더를 찾을 수 없습니다.');

      // 같은 영상이 두 폴더에 속하지 않도록 겹치는 폴더는 받지 않는다.
      const overlap = listFolders().find((f) => containsPath(f.path, path) || containsPath(path, f.path));
      if (overlap) throw new HttpError(409, `이미 등록된 폴더와 겹칩니다: ${overlap.path}`);

      const { lastInsertRowid } = db.prepare('INSERT INTO folders (path, added_at) VALUES (?, ?)').run(path, Date.now());
      return reply.status(201).send(getFolder(Number(lastInsertRowid)));
    },
  );

  app.delete<{ Params: { id: number } }>('/api/folders/:id', { schema: { params: idParams } }, async (request) => {
    if (jobs.list().some((job) => job.status === 'running' || job.status === 'queued')) {
      throw new HttpError(409, '진행 중인 작업이 끝난 뒤에 제거하세요.');
    }
    // 기록만 지우고 얼굴 이미지를 남기는 일이 없게 먼저 확인한다.
    await requireImages(deps.paths);
    const { changes } = db.prepare('DELETE FROM folders WHERE id = ?').run(request.params.id);
    if (!changes) throw new HttpError(404, '폴더를 찾을 수 없습니다.');
    // 얼굴은 민감한 정보라 기록과 함께 이미지도 바로 지운다.
    removeEmptyPeople(db);
    await removeOrphanSheets(deps);
    return { ok: true };
  });

  app.post<{ Body: { folderId?: number } | null }>(
    API.scan,
    { schema: { body: { type: ['object', 'null'], properties: { folderId: { type: 'integer' } } } } },
    (request) => {
      const folderId = request.body?.folderId;
      const targets = folderId === undefined ? listFolders() : [getFolder(folderId)].filter((f) => f !== undefined);
      if (!targets.length) throw new HttpError(folderId === undefined ? 400 : 404, '스캔할 폴더가 없습니다.');
      const label = targets.length === 1 ? `스캔: ${targets[0]!.path}` : `전체 스캔 (폴더 ${targets.length}개)`;
      const ids = targets.map((f) => f.id);
      return jobs.enqueue(
        'scan',
        label,
        async (ctx) => {
          const summary = await scanFolders(deps, ids, ctx);
          if (deps.settings.get().autoAnalyzePeople && !ctx.signal.aborted && summary.changedIds.length > 0) {
            deps.people.enqueueAfterScan(summary.changedIds);
          }
        },
        `scan:${folderId ?? 'all'}`,
      );
    },
  );

  app.get<{ Querystring: VideoListQuery }>(
    API.videos,
    {
      schema: {
        querystring: {
          type: 'object',
          properties: {
            search: { type: 'string' },
            folderId: { type: 'integer' },
            groupId: groupIdSchema,
            excludedFrom: { type: 'integer' },
            personId: { type: 'integer' },
            status: { enum: ['ok', 'error', 'missing'] },
            sort: { enum: Object.keys(SORT_COLUMNS), default: 'addedAt' },
            order: { enum: ['asc', 'desc'], default: 'desc' },
            offset: { type: 'integer', minimum: 0, default: 0 },
            limit: { type: 'integer', minimum: 1, maximum: 500, default: 100 },
          },
        },
      },
    },
    (request): VideoListResult => {
      const { search, folderId, groupId, excludedFrom, personId, status, sort = 'addedAt', order = 'desc', offset = 0, limit = 100 } = request.query;
      const where: string[] = [];
      const params: (string | number)[] = [];
      for (const word of search?.split(/\s+/).filter(Boolean) ?? []) {
        where.push("v.file_name LIKE ? ESCAPE '\\'");
        params.push(`%${word.replace(/[\\%_]/g, '\\$&')}%`);
      }
      if (folderId !== undefined) {
        where.push('v.folder_id = ?');
        params.push(folderId);
      }
      for (const filter of [
        groupId !== undefined && groupFilter(groupId),
        excludedFrom !== undefined && excludedFilter(excludedFrom),
        personId !== undefined && personFilter(personId),
      ]) {
        if (!filter) continue;
        where.push(filter.sql);
        params.push(...filter.params);
      }
      if (status) {
        where.push('v.status = ?');
        params.push(status);
      }
      const filter = where.length ? `WHERE ${where.join(' AND ')}` : '';
      const { total } = db.prepare(`SELECT COUNT(*) AS total FROM videos v ${filter}`).get(...params) as { total: number };
      const rows = db
        .prepare(`${VIDEO_SELECT} ${filter} ORDER BY ${SORT_COLUMNS[sort]} ${order}, v.id ${order} LIMIT ? OFFSET ?`)
        .all(...params, limit, offset);
      return { items: rows.map(toVideoItem), total };
    },
  );

  app.get<{ Params: { id: number } }>('/api/videos/:id', { schema: { params: idParams } }, (request) => {
    const video = videos.get(request.params.id);
    if (!video) throw new HttpError(404, '영상을 찾을 수 없습니다.');
    return video;
  });
};
