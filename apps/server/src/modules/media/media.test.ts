import assert from 'node:assert/strict';
import { readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import sharp from 'sharp';
import { API, type CoverCandidate, type Job, type Settings, type VideoAssets, type VideoListResult } from '@tvm/shared';
import type { AppOptions } from '../../app.ts';
import type { Frame } from '../../core/contracts.ts';
import { sampleTimes } from '../../core/frames.ts';
import { createTestApp } from '../../core/testing.ts';
import { parsePpm } from './extract.ts';
import type { GenerateOptions } from './generate.ts';
import { pickCandidates, scoreFrames } from './score.ts';

type Ctx = Awaited<ReturnType<typeof createTestApp>>;

async function setup(t: TestContext, make: (ctx: Ctx) => void, options: Omit<AppOptions, 'dataDir'> = {}, settings: Partial<Settings> = {}) {
  const ctx = await createTestApp(t, options);
  const { app, deps, videosDir } = ctx;
  deps.settings.update({ frameCount: 12, tileSize: 80, autoAnalyzePeople: false, ...settings });
  make(ctx);
  await app.inject({ method: 'POST', url: API.folders, payload: { path: videosDir } });
  const scan = async () => {
    await app.inject({ method: 'POST', url: API.scan });
    await deps.jobs.idle();
  };
  await scan();
  const { items } = (await app.inject({ url: `${API.videos}?sort=fileName&order=asc` })).json<VideoListResult>();
  const start = async (payload: GenerateOptions = {}) => {
    const response = await app.inject({ method: 'POST', url: API.generate, payload });
    assert.equal(response.statusCode, 200, response.body);
    return response.json<Job>();
  };
  return {
    ...ctx,
    scan,
    items,
    start,
    id: items[0]!.id,
    assets: (id: number) => deps.videos.get(id)!.assets!,
    files: () => [...readdirSync(deps.paths.coversDir), ...readdirSync(deps.paths.spritesDir)].sort(),
    async generate(payload: GenerateOptions = {}) {
      const { id } = await start(payload);
      await deps.jobs.idle();
      return deps.jobs.list().find((job) => job.id === id)!;
    },
    putCover: (id: number, body: Buffer, type = 'image/png') =>
      app.inject({ method: 'PUT', url: API.cover(id), payload: body, headers: { 'content-type': type } }),
  };
}

const png = (width: number, height: number, background = '#c04020') =>
  sharp({ create: { width, height, channels: 3, background } }).png().toBuffer();

const near = (actual: number, expected: number, tolerance: number) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} != ${expected}`);

test('커버와 스프라이트를 만들고, 다시 실행하면 건너뛰고, 원본이 바뀌면 다시 만든다', async (t) => {
  const hashed: Frame[][] = [];
  const hasher = { saveFrameHashes: (_: unknown, frames: Frame[]) => void hashed.push(frames) };
  const ctx = await setup(t, ({ makeVideo }) => makeVideo('a.mp4', { seconds: 4 }), { overrides: { hasher } });
  const { app, deps, id } = ctx;
  assert.equal((await app.inject({ url: API.cover(id) })).statusCode, 404);
  assert.equal((await app.inject({ url: API.sprite(id) })).statusCode, 404);
  assert.deepEqual((await app.inject({ url: API.coverCandidates(id) })).json(), []);

  const job = await ctx.generate();
  assert.deepEqual([job.status, job.message, job.processed, job.total], ['done', '완료 1, 실패 0', 1, 1]);
  assert.equal(hashed.length, 1);
  assert.equal(hashed[0]!.length, 12);

  const first = ctx.assets(id);
  const sprite = first.sprite!;
  assert.deepEqual([sprite.cols, sprite.rows, sprite.count, sprite.tileWidth, sprite.tileHeight], [10, 2, 12, 80, 45]);
  assert.equal(sprite.timesSec.length, 12);
  near(sprite.timesSec[0]!, 4 / 24, 0.01);
  assert.equal(first.coverSource, 'auto');

  const spriteResponse = await app.inject({ url: API.sprite(id) });
  assert.equal(spriteResponse.headers['cache-control'], 'private, max-age=31536000, immutable');
  assert.equal(spriteResponse.headers['content-type'], 'image/jpeg');
  const spriteMeta = await sharp(spriteResponse.rawPayload).metadata();
  assert.deepEqual([spriteMeta.format, spriteMeta.width, spriteMeta.height], ['jpeg', 800, 90]);
  const coverMeta = await sharp((await app.inject({ url: API.cover(id) })).rawPayload).metadata();
  assert.deepEqual([coverMeta.width, coverMeta.height], [320, 180]);

  const candidates = (await app.inject({ url: API.coverCandidates(id) })).json<CoverCandidate[]>();
  assert.ok(candidates.length >= 1 && candidates.length <= 8);
  assert.equal(candidates[0]!.timeSec, first.coverTimeSec);

  const files = ctx.files();
  assert.equal(files.length, 2);
  assert.equal((await ctx.generate()).total, 0);
  assert.equal((await ctx.generate({ videoIds: [id] })).total, 0);
  assert.deepEqual(ctx.files(), files);

  assert.equal((await ctx.generate({ force: true })).total, 1);
  const forced = ctx.assets(id).version;
  assert.ok(forced > first.version);
  assert.equal(ctx.files().length, 2);
  assert.ok(ctx.files().every((file) => file.endsWith('.jpg') && !files.includes(file)));

  ctx.makeVideo('a.mp4', { seconds: 3, source: 'smptebars' });
  await ctx.scan();
  assert.equal((await ctx.generate()).total, 1);
  assert.ok(ctx.assets(id).version > forced);
  assert.ok(ctx.assets(id).sprite!.timesSec.at(-1)! < 3);

  rmSync(join(deps.paths.spritesDir, readdirSync(deps.paths.spritesDir)[0]!));
  assert.equal((await ctx.generate()).total, 1);
  assert.equal(ctx.files().length, 2);
});

test('1초 미만, 세로, 비정방 픽셀 영상을 처리한다', async (t) => {
  const ctx = await setup(t, ({ makeVideo }) => {
    makeVideo('1-short.mp4', { seconds: 0.5 });
    makeVideo('2-tall.mp4', { size: '180x320' });
    makeVideo('3-wide-pixels.mp4', { size: '180x180', args: ['-vf', 'setsar=2/1'] });
    makeVideo('4-one-frame.mp4', { seconds: 0.1 });
  });
  assert.equal((await ctx.generate()).message, '완료 4, 실패 0');
  const sprites = ctx.items.map((v) => ctx.assets(v.id).sprite!);
  assert.deepEqual(sprites.map((s) => [s.tileWidth, s.tileHeight]), [[80, 45], [45, 80], [80, 40], [80, 45]]);
  assert.equal(sprites[0]!.count, 5);
  assert.equal(sprites[0]!.rows, 1);
  assert.equal(sprites[3]!.count, 1);
});

test('검은 화면으로 시작하면 그 구간을 커버로 고르지 않는다', async (t) => {
  const ctx = await setup(t, ({ makeVideo }) =>
    makeVideo('a.mp4', { seconds: 6, args: ['-vf', "drawbox=color=black:t=fill:enable='lt(t,3)'"] }),
  );
  await ctx.generate();
  assert.ok(ctx.assets(ctx.id).coverTimeSec! >= 3);
  const candidates = (await ctx.app.inject({ url: API.coverCandidates(ctx.id) })).json<CoverCandidate[]>();
  assert.ok(candidates.every((c) => c.timeSec >= 3 && c.score > 0 && c.score <= 1));
});

test('손상된 영상이 있어도 나머지를 계속하고 실패 수를 알린다', async (t) => {
  const ctx = await setup(t, ({ makeVideo }) => {
    makeVideo('a.mp4');
    makeVideo('b.mp4');
    makeVideo('c.mp4');
  });
  const [a, b, c] = ctx.items;
  // 스캔한 뒤에 내용이 깨지거나 사라진 경우
  writeFileSync(a!.path, Buffer.alloc(statSync(a!.path).size));
  rmSync(c!.path);
  const job = await ctx.generate();
  assert.equal(job.status, 'done');
  assert.match(job.message!, /^완료 1, 실패 2 \((a\.mp4: 장면을 읽을 수 없습니다\.|c\.mp4: 영상 파일을 찾을 수 없습니다\.) 등\)$/);
  assert.equal(ctx.deps.videos.get(a!.id)!.assets, null);
  assert.ok(ctx.assets(b!.id).sprite);
  assert.equal(ctx.files().length, 2);
  assert.equal((await ctx.generate()).total, 2);
});

test('작업을 취소하면 멈추고 이미 만든 결과만 남는다', async (t) => {
  const ctx = await setup(t, ({ makeVideo }) => {
    makeVideo('a.mp4');
    makeVideo('b.mp4');
    makeVideo('c.mp4');
  });
  const { jobs } = ctx.deps;
  const order = ctx.items.toSorted((x, y) => x.id - y.id);
  jobs.subscribe((job) => {
    if (job.type === 'generate' && job.message === `만드는 중: ${order[1]!.fileName}`) jobs.cancel(job.id);
  });
  assert.equal((await ctx.generate()).status, 'cancelled');
  assert.deepEqual(order.map((v) => ctx.deps.videos.get(v.id)!.assets !== null), [true, false, false]);
  assert.equal(ctx.files().length, 2);
});

test('사용자가 고른 커버는 다시 생성해도 유지한다', async (t) => {
  const ctx = await setup(t, ({ makeVideo }) => {
    makeVideo('a.mp4');
    makeVideo('b.mp4');
  });
  const [a, b] = ctx.items.map((v) => v.id) as [number, number];
  // 생성하기 전에도 올릴 수 있고, 그래도 스프라이트는 만들어야 한다.
  const upload = await ctx.putCover(a, await png(3000, 1000));
  assert.equal(upload.statusCode, 200, upload.body);
  const uploaded = upload.json<VideoAssets>();
  assert.deepEqual([uploaded.coverSource, uploaded.coverTimeSec, uploaded.sprite], ['upload', null, null]);
  const picked = await ctx.app.inject({ method: 'POST', url: API.cover(b), payload: { timeSec: 1.5 } });
  assert.equal(picked.json<VideoAssets>().coverTimeSec, 1.5);
  const covers = async () => Promise.all([a, b].map(async (id) => (await ctx.app.inject({ url: API.cover(id) })).rawPayload));
  const before = await covers();
  const meta = await sharp(before[0]!).metadata();
  assert.deepEqual([meta.format, meta.width, meta.height], ['jpeg', 1280, 427]);

  assert.equal((await ctx.generate()).message, '완료 2, 실패 0');
  await ctx.generate({ force: true });
  assert.deepEqual(await covers(), before);
  assert.deepEqual([ctx.assets(a).coverSource, ctx.assets(b).coverSource], ['upload', 'frame']);
  assert.ok(ctx.assets(a).sprite);
  assert.ok(ctx.assets(a).version > uploaded.version);
  assert.equal(ctx.files().length, 4);

  // 커버 파일이 사라졌으면 자동 커버로 되살린다.
  rmSync(join(ctx.deps.paths.coversDir, readdirSync(ctx.deps.paths.coversDir).find((f) => f.startsWith(`${a}-`))!));
  assert.equal((await ctx.generate()).total, 1);
  assert.equal(ctx.assets(a).coverSource, 'auto');
});

test('생성하는 동안 사용자가 올린 커버를 덮어쓰지 않는다', async (t) => {
  let onHash = () => {};
  const ctx = await setup(t, ({ makeVideo }) => makeVideo('a.mp4'), { overrides: { hasher: { saveFrameHashes: () => onHash() } } });
  const image = await png(64, 64);
  let upload: Promise<{ statusCode: number }> | undefined;
  const { extractAt } = ctx.deps.frames;
  ctx.deps.frames.extractAt = async (video, times, options) => {
    const frames = await extractAt(video, times, options);
    // 자동 커버용 장면까지 뽑은 뒤, 저장하기 직전에 올린다.
    if (times.length === 1) {
      upload = ctx.putCover(ctx.id, image).then((r) => r);
      assert.equal((await upload).statusCode, 200);
    }
    return frames;
  };
  let hashed = false;
  onHash = () => void (hashed = true);
  assert.equal((await ctx.generate()).message, '완료 1, 실패 0');
  assert.ok(upload && hashed);
  assert.equal(ctx.assets(ctx.id).coverSource, 'upload');
  assert.ok(ctx.assets(ctx.id).sprite);
  assert.equal(ctx.files().length, 2);
});

test('커버 요청의 잘못된 입력을 이해할 수 있는 문장으로 거부한다', async (t) => {
  const ctx = await setup(t, ({ makeVideo }) => makeVideo('a.mp4'));
  const { app, id } = ctx;
  const post = async (videoId: number, payload: object) => (await app.inject({ method: 'POST', url: API.cover(videoId), payload })).statusCode;
  assert.equal(await post(id, { timeSec: 99 }), 400);
  assert.equal(await post(id, { timeSec: -1 }), 400);
  assert.equal(await post(id, {}), 400);
  assert.equal(await post(999, { timeSec: 0 }), 404);

  const put = async (...args: Parameters<typeof ctx.putCover>) => {
    const response = await ctx.putCover(...args);
    return [response.statusCode, response.json<{ error: string }>().error];
  };
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>');
  assert.deepEqual(await put(id, Buffer.alloc(20 * 1024 * 1024 + 1)), [413, '이미지는 20MB까지 올릴 수 있습니다.']);
  assert.deepEqual(await put(id, svg, 'image/svg+xml'), [415, 'JPEG, PNG, WebP 이미지만 올릴 수 있습니다.']);
  assert.deepEqual(await put(id, Buffer.from('{}'), 'application/json'), [415, 'JPEG, PNG, WebP 이미지만 올릴 수 있습니다.']);
  assert.equal((await put(id, svg, 'image/png'))[0], 400);
  assert.equal((await put(id, Buffer.from('x')))[0], 400);
  assert.equal((await put(999, await png(4, 4)))[0], 404);
  // 이미지 파서는 다른 라우트에 적용되지 않는다.
  const other = await app.inject({ method: 'POST', url: API.folders, payload: await png(4, 4), headers: { 'content-type': 'image/png' } });
  assert.equal(other.statusCode, 415);
  assert.deepEqual(ctx.files(), []);
});

test('요청한 순서대로 장면을 주고 없는 시각은 뺀다', async (t) => {
  // 앞 1초는 어둡고 뒤 1초는 밝다.
  const ctx = await setup(t, ({ makeVideo }) =>
    makeVideo('a.mp4', { args: ['-vf', "drawbox=color=white:t=fill,drawbox=color=black:t=fill:enable='lt(t,1)'"] }),
  );
  const { frames, videos } = ctx.deps;
  const video = videos.get(ctx.id)!;
  const result = await frames.extractAt(video, [1.5, 50, 0.5, 1.9], { size: 64 });
  assert.deepEqual(result.map((f) => f.timeSec), [1.5, 0.5, 1.9]);
  assert.ok(result[0]!.data[0]! > 200 && result[1]!.data[0]! < 50);
  assert.ok(result.every((f) => f.data.length === f.width * f.height * 3 && Math.max(f.width, f.height) === 64));
  assert.deepEqual(await frames.extractAt(video, [], { size: 64 }), []);
  await assert.rejects(frames.extractAt(video, [0], { size: 64, signal: AbortSignal.abort(new Error('취소됨')) }), /취소됨/);
});

test('빠른 탐색이 비면 정확한 탐색으로 다시 찾는다', async (t) => {
  const ctx = await setup(t, ({ makeVideo }) => makeVideo('a.mp4'));
  const { ffmpeg, frames, videos } = ctx.deps;
  const run = ffmpeg.run;
  let accurate = 0;
  ffmpeg.run = async (tool, args, options) => {
    if (args.includes('-ss')) return { stdout: Buffer.alloc(0), stderr: '' };
    accurate++;
    return run(tool, args, options);
  };
  const times = Array.from({ length: 130 }, (_, i) => (195 - i) / 100);
  const result = await frames.extractAt(videos.get(ctx.id)!, times, { size: 64 });
  assert.equal(accurate, 2);
  // 마지막 장면(1.9초) 뒤의 시각만 빠진다.
  assert.deepEqual(result.map((f) => f.timeSec), times.filter((time) => time <= 1.9));
});

test('실행 중에 다시 요청하면 새로 스캔한 영상을 놓치지 않는다', async (t) => {
  const ctx = await setup(t, ({ makeVideo }) => makeVideo('a.mp4'));
  const running = await ctx.start();
  while (ctx.deps.jobs.list().find((j) => j.id === running.id)!.total === null) await new Promise((r) => setTimeout(r, 5));
  const queued = await ctx.start();
  assert.notEqual(queued.id, running.id);
  assert.equal((await ctx.start()).id, queued.id);
  await ctx.deps.jobs.idle();
});

test('장면 시각은 구간의 중간이고 실제 프레임 수를 넘지 않는다', () => {
  assert.deepEqual(sampleTimes({ durationSec: 10, fps: 30 }, 5), [1, 3, 5, 7, 9]);
  assert.deepEqual(sampleTimes({ durationSec: 0.2, fps: 10 }, 100), [0, 0.1]);
  assert.deepEqual(sampleTimes({ durationSec: 0.4, fps: 10 }, 3), [0.066, 0.2, 0.3]);
  assert.deepEqual(sampleTimes({ durationSec: 0.01, fps: 10 }, 100), [0]);
  assert.deepEqual(sampleTimes({ durationSec: null, fps: null }, 100), [0]);
});

test('단색과 흐린 장면은 낮은 점수를 받고, 후보는 서로 떨어져 있다', async () => {
  const size = { width: 80, height: 45 };
  const paint = (fn: (x: number, y: number) => number): Buffer =>
    Buffer.from(Array.from({ length: 80 * 45 * 3 }, (_, i) => fn(Math.floor(i / 3) % 80, Math.floor(i / 240))));
  const sharpData = paint((x, y) => ((x >> 3) + (y >> 3)) % 2 ? 200 : 40);
  const blurred = await sharp(sharpData, { raw: { ...size, channels: 3 } }).blur(2).raw().toBuffer();
  const images = [paint(() => 0), paint(() => 128), blurred, sharpData, paint(() => 255)];
  const scores = scoreFrames(images.map((data, timeSec) => ({ timeSec, ...size, data }))).map((s) => s.score);
  assert.deepEqual([scores[0], scores[1], scores[4]], [0, 0, 0]);
  assert.ok(scores[3]! > scores[2]! && scores[2]! > 0);

  const picked = pickCandidates(Array.from({ length: 100 }, (_, i) => ({ timeSec: i, score: 1 - i / 200 })), 100);
  assert.equal(picked.length, 8);
  assert.ok(picked.every((p, i) => i === 0 || p.timeSec - picked[i - 1]!.timeSec >= 6.25));
  assert.deepEqual(pickCandidates([{ timeSec: 1, score: 0 }, { timeSec: 9, score: 0 }], 10), [{ timeSec: 1, score: 0 }]);
});

test('PPM 여러 장을 나누고 잘린 이미지는 버린다', () => {
  const one = Buffer.concat([Buffer.from('P6\n2 1\n255\n'), Buffer.from([10, 80, 54, 10, 32, 9])]);
  const images = parsePpm(Buffer.concat([one, one, one.subarray(0, -1)]));
  assert.deepEqual(images.map((i) => [i.width, i.height, [...i.data]]), Array(2).fill([2, 1, [10, 80, 54, 10, 32, 9]]));
  assert.deepEqual(parsePpm(Buffer.alloc(0)), []);
});
