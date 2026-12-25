// 실제 영상 폴더로 속도와 중복 탐지 정확도를 잰다. 원본은 읽기만 하고 데이터는 임시 폴더에 둔다.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { copyFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { API, DEFAULT_SETTINGS, type DuplicateListResult, type Folder, type Job, type Settings, type VideoItem, type VideoListResult } from '@tvm/shared';
import { createApp } from '../../apps/server/src/app.ts';
import { HttpError } from '../../apps/server/src/core/errors.ts';
import { walkVideos } from '../../apps/server/src/modules/library/walk.ts';
import { ENCODE } from './fixtures.ts';

const USAGE = `사용법: node tests/e2e/benchmark.ts <speed|accuracy|groups> <영상 폴더> [옵션]

  speed      스캔 시간과 장면 수, 동시 실행 수별 생성 시간
  accuracy   표본으로 사본을 만들어 유사도 기준별 누락과 오탐
  groups     폴더 전체를 검사해 찾은 묶음을 눈으로 확인할 HTML로 저장

  --videos <수>    표본 영상 수 (기본 4)
  --rounds <수>    speed 반복 횟수 (기본 2)
  --report <폴더>  groups 결과를 저장할 새 폴더 (groups에서 필수)
  --data <폴더>    groups의 중간 데이터를 남길 폴더. 중단해도 같은 폴더로 다시 실행하면 이어서 한다.`;

const FRAME_COUNTS = [50, 100, 200];
const CONCURRENCIES = [2, 4, 8];
const THRESHOLDS = [0.8, 0.85, 0.9, 0.95];
const CLIP_SECONDS = 180;

/** 기준 구간에서 만드는 사본. 순서대로 재인코딩과 축소, 앞 자르기, 뒤 자르기, 앞뒤 자르기 */
const COPIES: [name: string, args: string[]][] = [
  ['small', []],
  ['head', ['-ss', '5']],
  ['tail', ['-t', String(CLIP_SECONDS - 10)]],
  ['both', ['-ss', '7', '-t', String(CLIP_SECONDS - 15)]],
];

async function openWorkspace(keepDir?: string) {
  const root = mkdtempSync(join(realpathSync.native(tmpdir()), 'tvm-bench-'));
  const { app, deps } = await createApp({ dataDir: keepDir ?? join(root, 'data') });
  deps.settings.update({ autoAnalyzePeople: false });
  // 실제 영상을 다루므로 파일을 옮기거나 여는 요청은 모두 막는다.
  app.addHook('onRequest', async ({ url }) => {
    if (url === API.trash || url === API.deleteDuplicates || /\/(open|reveal)$/.test(url)) throw new HttpError(403, '측정 중에는 쓸 수 없습니다.');
  });
  const request = async <T>(method: 'GET' | 'POST' | 'PATCH', url: string, payload?: object): Promise<T> => {
    const response = await app.inject({ method, url, ...(payload && { payload }) });
    if (response.statusCode >= 400) throw new Error(`${method} ${url}: ${response.body}`);
    return response.json() as T;
  };
  return {
    root,
    deps,
    request,
    /** 작업이 끝날 때까지 기다리고 걸린 초를 함께 돌려준다. */
    async run(url: string, payload: object = {}) {
      const start = performance.now();
      const { id } = await request<Job>('POST', url, payload);
      const timer = setInterval(() => {
        const { processed, total, message } = deps.jobs.list().find((item) => item.id === id)!;
        console.log(`  ${Math.round((performance.now() - start) / 60_000)}분: ${processed}/${total ?? '?'} ${message ?? ''}`);
      }, 60_000);
      await deps.jobs.idle();
      clearInterval(timer);
      const seconds = (performance.now() - start) / 1000;
      const job = deps.jobs.list().find((item) => item.id === id)!;
      if (job.status !== 'done') throw new Error(`${job.label}: ${job.error ?? job.status}`);
      return { job, seconds };
    },
    async addFolder(path: string): Promise<Folder> {
      const known = (await request<Folder[]>('GET', API.folders)).find((item) => item.path.toLowerCase() === path.toLowerCase());
      return known ?? request<Folder>('POST', API.folders, { path });
    },
    async videos(folderId: number): Promise<VideoItem[]> {
      const items: VideoItem[] = [];
      for (;;) {
        const page = await request<VideoListResult>('GET', `${API.videos}?folderId=${folderId}&limit=500&offset=${items.length}`);
        items.push(...page.items);
        if (!page.items.length || items.length >= page.total) return items;
      }
    },
    settings: (patch: Partial<Settings>) => request<Settings>('PATCH', API.settings, patch),
    async close() {
      await app.close();
      rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
    },
  };
}

type Workspace = Awaited<ReturnType<typeof openWorkspace>>;

const snapshot = async (folder: string) =>
  JSON.stringify((await walkVideos(folder, DEFAULT_SETTINGS.videoExtensions)).files.sort((a, b) => (a.path < b.path ? -1 : 1)));

/** 디코딩할 양(길이 x 화소 수) 순으로 늘어놓고 고르게 뽑는다. */
function pickSample(videos: VideoItem[], count: number, minSeconds = 0): VideoItem[] {
  const work = (video: VideoItem) => video.durationSec! * (video.width ?? 0) * (video.height ?? 0);
  const usable = videos.filter((video) => video.status === 'ok' && video.durationSec !== null && video.durationSec >= minSeconds);
  usable.sort((a, b) => work(a) - work(b));
  if (usable.length <= count) return usable;
  return Array.from({ length: count }, (_, i) => usable[Math.floor(((i + 0.5) * usable.length) / count)]!);
}

const describe = (video: VideoItem) => `${video.width}x${video.height} ${video.videoCodec} ${Math.round((video.durationSec ?? 0) / 60)}분`;

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
};

async function scan(space: Workspace, folder: string) {
  const { id } = await space.addFolder(folder);
  const { job, seconds } = await space.run(API.scan, { folderId: id });
  const videos = await space.videos(id);
  console.log(`스캔: 영상 ${videos.length}개, ${seconds.toFixed(1)}초 (${job.message})`);
  return videos;
}

async function speed(space: Workspace, folder: string, count: number, rounds: number) {
  const sample = pickSample(await scan(space, folder), count);
  if (!sample.length) throw new Error('읽을 수 있는 영상이 없습니다.');
  const videoIds = sample.map((video) => video.id);
  console.log(`표본: ${sample.map(describe).join(', ')}`);

  const generate = async (frameCount: number, ffmpegConcurrency: number) => {
    await space.settings({ frameCount, ffmpegConcurrency });
    const { job, seconds } = await space.run(API.generate, { videoIds, force: true });
    if (!job.message?.endsWith('실패 0')) console.warn(`생성 실패가 있습니다: ${job.message}`);
    return seconds / videoIds.length;
  };
  const first = await generate(DEFAULT_SETTINGS.frameCount, DEFAULT_SETTINGS.ffmpegConcurrency);
  console.log(`처음 읽을 때(기본값): 영상당 ${first.toFixed(2)}초`);
  // 장면 수가 많으면 읽는 위치도 늘어난다. 조합마다 캐시 상태가 같도록 가장 많은 장면으로 한 번 읽어 둔다.
  await generate(Math.max(...FRAME_COUNTS), DEFAULT_SETTINGS.ffmpegConcurrency);

  const combos = FRAME_COUNTS.flatMap((frames) => CONCURRENCIES.map((concurrency) => ({ frames, concurrency, seconds: [] as number[] })));
  for (let round = 0; round < rounds; round++) {
    // 순서에 따른 영향을 줄이려고 반복마다 섞는다.
    const order = combos.map((combo) => ({ combo, key: Math.random() })).sort((a, b) => a.key - b.key);
    for (const { combo } of order) combo.seconds.push(await generate(combo.frames, combo.concurrency));
  }
  console.table(
    combos.map(({ frames, concurrency, seconds }) => ({
      '장면 수': frames,
      '동시 실행': concurrency,
      '영상당 초(중앙값)': Number(median(seconds).toFixed(2)),
      최소: Number(Math.min(...seconds).toFixed(2)),
      최대: Number(Math.max(...seconds).toFixed(2)),
    })),
  );
}

async function accuracy(space: Workspace, folder: string, count: number) {
  const sources = pickSample(await scan(space, folder), count, CLIP_SECONDS + 60);
  if (sources.length < 2) throw new Error(`${CLIP_SECONDS + 60}초 이상인 영상이 2개 이상 필요합니다.`);
  console.log(`표본: ${sources.map(describe).join(', ')}`);
  const copiesDir = join(space.root, 'copies');
  mkdirSync(copiesDir);
  const ffmpeg = (...args: string[]) => space.deps.ffmpeg.run('ffmpeg', ['-v', 'error', '-nostdin', '-y', ...args], { timeoutMs: 600_000 });
  const scale = (height: number) => ['-map', '0:V:0', '-vf', `scale=-2:${height}`, ...ENCODE];
  await Promise.all(
    sources.map(async (video, i) => {
      const base = join(copiesDir, `${i}-base.mp4`);
      const start = String(Math.floor((video.durationSec! - CLIP_SECONDS) / 2));
      await ffmpeg('-ss', start, '-t', String(CLIP_SECONDS), '-i', video.path, ...scale(480), base);
      await Promise.all(COPIES.map(([name, args]) => ffmpeg(...args, '-i', base, ...scale(270), join(copiesDir, `${i}-${name}.mp4`))));
    }),
  );

  // 장면 수별 계산은 서로 영향을 주지 않으므로 데이터 폴더를 나눠 동시에 실행한다.
  const results = await Promise.allSettled(FRAME_COUNTS.map((frameCount) => compareThresholds(copiesDir, frameCount, sources.length)));
  console.table(results.flatMap((result) => (result.status === 'fulfilled' ? result.value : [])));
  const failure = results.find((result) => result.status === 'rejected');
  if (failure) throw failure.reason;
}

async function compareThresholds(copiesDir: string, frameCount: number, sourceCount: number): Promise<object[]> {
  const space = await openWorkspace();
  try {
    const { id } = await space.addFolder(copiesDir);
    await space.settings({ frameCount });
    await space.run(API.scan);
    await space.run(API.generate);
    const rows: object[] = [];
    for (const similarityThreshold of THRESHOLDS) {
      await space.settings({ similarityThreshold });
      await space.run(API.dedupe);
      const { groups } = await space.request<DuplicateListResult>('GET', `${API.duplicates}?limit=500`);
      const joined = groups.map(({ members }) => members.map(({ video }) => video.fileName.replace('.mp4', '')));
      const mixed = joined.filter((names) => new Set(names.map((name) => name.split('-')[0])).size > 1);
      const missed: string[] = [];
      for (let i = 0; i < sourceCount; i++) {
        const group = joined.find((names) => names.includes(`${i}-base`)) ?? [];
        for (const [name] of COPIES) if (!group.includes(`${i}-${name}`)) missed.push(`${i}-${name}`);
      }
      rows.push({
        '장면 수': frameCount,
        '유사도 기준': similarityThreshold,
        누락: `${missed.length}/${sourceCount * COPIES.length}`,
        '다른 영상이 섞인 묶음': mixed.length,
        '놓친 사본': missed.join(' '),
        '섞인 영상': mixed.map((names) => names.join('+')).join(' '),
      });
    }
    return rows;
  } finally {
    await space.close();
  }
}

const escape = (text: string) => text.replace(/[&<>"]/g, (char) => `&#${char.charCodeAt(0)};`);

async function groups(space: Workspace, folder: string, report: string) {
  mkdirSync(report);
  const videos = await scan(space, folder);
  const { job, seconds } = await space.run(API.generate);
  console.log(`생성: ${seconds.toFixed(0)}초, 영상당 ${(seconds / Math.max(1, videos.length)).toFixed(2)}초 (${job.message})`);
  const check = await space.run(API.dedupe);
  console.log(`중복 검사: ${check.seconds.toFixed(1)}초 (${check.job.message})`);

  const result: DuplicateListResult = { groups: [], total: 0 };
  do {
    const page = await space.request<DuplicateListResult>('GET', `${API.duplicates}?limit=500&offset=${result.groups.length}`);
    if (!page.groups.length) break;
    result.groups.push(...page.groups);
    result.total = page.total;
  } while (result.groups.length < result.total);

  const sections: string[] = [];
  for (const [index, group] of result.groups.entries()) {
    const members: string[] = [];
    for (const { video, similarity } of group.members) {
      const row = space.deps.db.prepare('SELECT sprite_file FROM video_assets WHERE video_id = ?').get(video.id);
      const image = row?.sprite_file ? `${video.id}.jpg` : null;
      if (image) await copyFile(join(space.deps.paths.spritesDir, String(row!.sprite_file)), join(report, image));
      members.push(
        `<figure><figcaption>${escape(video.path)}<br>${describe(video)}, 유사도 ${(similarity * 100).toFixed(1)}%</figcaption>${image ? `<img src="${image}" loading="lazy">` : ''}</figure>`,
      );
    }
    sections.push(`<h2>${index + 1}. ${group.kind === 'exact' ? '완전 일치' : '유사 영상'}</h2><div>${members.join('')}</div>`);
  }
  const style = 'body{font:14px sans-serif}div{display:flex;gap:12px;overflow-x:auto}figure{margin:0;flex:0 0 45%}img{width:100%}';
  const file = join(report, 'index.html');
  writeFileSync(file, `<!doctype html><meta charset="utf-8"><title>중복 묶음 ${result.total}개</title><style>${style}</style>${sections.join('')}`);
  console.log(`묶음 ${result.total}개: ${file}`);
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    videos: { type: 'string', default: '4' },
    rounds: { type: 'string', default: '2' },
    report: { type: 'string' },
    data: { type: 'string' },
  },
});
const [mode, input] = positionals;
const [count, rounds] = [Number(values.videos), Number(values.rounds)];
const valid = input && ['speed', 'accuracy', 'groups'].includes(mode!) && count >= 1 && rounds >= 1 && (mode === 'groups' ? values.report : !values.data);
if (!valid) {
  console.error(USAGE);
  process.exit(1);
}

const folder = resolve(input);
const before = await snapshot(folder);
const space = await openWorkspace(values.data && resolve(values.data));
try {
  if (mode === 'speed') await speed(space, folder, count, rounds);
  else if (mode === 'accuracy') await accuracy(space, folder, count);
  else await groups(space, folder, resolve(values.report!));
} finally {
  await space.close();
  if ((await snapshot(folder)) === before) console.log('원본 확인: 측정 전후의 파일 목록, 크기, 수정 시각이 같습니다.');
  else {
    console.error('원본 확인: 측정 전후의 파일 목록이 다릅니다. 측정 중에 폴더가 바뀌었는지 확인하세요.');
    process.exitCode = 1;
  }
}
