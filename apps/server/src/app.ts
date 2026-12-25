import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import Fastify, { type FastifyInstance } from 'fastify';
import fastifyStatic from '@fastify/static';
import type { AppDeps, CoreDeps, SettingsStore } from './core/contracts.ts';
import { openDb } from './core/db.ts';
import { createFfmpeg } from './core/ffmpeg.ts';
import { imagesAvailable } from './core/image-dir.ts';
import { createJobQueue, registerJobRoutes } from './core/jobs.ts';
import { registerLocalOnly } from './core/local-only.ts';
import { createPaths } from './core/paths.ts';
import { createSettingsStore } from './core/settings.ts';
import { createVideoReader } from './core/videos.ts';
import { createFrameHasher, registerDedupe } from './modules/dedupe/index.ts';
import { registerGroups } from './modules/groups/index.ts';
import { registerLibrary } from './modules/library/index.ts';
import { createFrameExtractor, registerMedia } from './modules/media/index.ts';
import { createFaceEngine, createPeopleAnalyzer, registerPeople } from './modules/people/index.ts';
import { registerSystem } from './modules/system/index.ts';

export interface AppOptions {
  dataDir: string;
  logger?: boolean;
  /** 빌드한 웹 화면. 설치본은 소스와 폴더 구조가 달라 따로 준다. */
  webDir?: string;
  /** 설치본에 넣은 얼굴 인식 모델. 없으면 처음 쓸 때 내려받는다. */
  bundledModelsDir?: string;
  /** 테스트에서 특정 의존성을 가짜로 바꿀 때 쓴다. */
  overrides?: Partial<AppDeps>;
}

export interface TvmApp {
  app: FastifyInstance;
  deps: AppDeps;
}

export async function createApp({ dataDir, logger = false, webDir, bundledModelsDir, overrides = {} }: AppOptions): Promise<TvmApp> {
  let settings: SettingsStore;
  const paths = createPaths(dataDir, () => settings.get().imageDir);
  const db = openDb(paths.dbFile);
  settings = createSettingsStore(db);
  // 기본 위치의 폴더를 만든다. 사용자가 고른 폴더에 접근할 수 없어도 앱은 켜져야 설정을 바꿀 수 있다.
  await imagesAvailable(paths);
  const core: CoreDeps = {
    db,
    paths,
    settings,
    ffmpeg: createFfmpeg(settings),
    jobs: createJobQueue(),
    videos: createVideoReader(db),
    ...overrides,
  };
  const media = {
    ...core,
    frames: overrides.frames ?? createFrameExtractor(core),
    hasher: overrides.hasher ?? createFrameHasher(core),
    faces: overrides.faces ?? createFaceEngine(core, bundledModelsDir),
  };
  const deps: AppDeps = {
    ...media,
    people: overrides.people ?? createPeopleAnalyzer(media),
  };

  const app = Fastify({ logger });
  app.setErrorHandler((error: Error & { statusCode?: number }, request, reply) => {
    const status = error.statusCode ?? 500;
    if (status >= 500) request.log.error(error);
    reply.status(status).send({ error: error.message });
  });
  registerLocalOnly(app);
  registerJobRoutes(app, deps.jobs);
  registerLibrary(app, deps);
  registerGroups(app, deps);
  registerMedia(app, deps);
  registerDedupe(app, deps);
  registerPeople(app, deps);
  registerSystem(app, deps);

  const webDist = webDir ?? fileURLToPath(new URL('../../web/dist', import.meta.url));
  if (existsSync(webDist)) await app.register(fastifyStatic, { root: webDist });
  app.setNotFoundHandler((request, reply) => {
    const isPage = request.method === 'GET' && !request.url.startsWith('/api/');
    if (isPage && existsSync(webDist)) return reply.sendFile('index.html');
    return reply.status(404).send({ error: '찾을 수 없습니다.' });
  });

  app.addHook('onClose', async () => {
    for (const job of deps.jobs.list()) deps.jobs.cancel(job.id);
    await deps.jobs.idle();
    db.close();
  });
  return { app, deps };
}
