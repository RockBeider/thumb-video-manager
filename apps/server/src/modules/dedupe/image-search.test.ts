import assert from 'node:assert/strict';
import { randomFillSync } from 'node:crypto';
import { appendFileSync, copyFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import sharp from 'sharp';
import { API, type ImageVideoResult, type VideoListResult } from '@tvm/shared';
import type { Frame } from '../../core/contracts.ts';
import { createTestApp } from '../../core/testing.ts';
import { borderOf, commonBorder, crop } from './black-border.ts';

async function setup(t: TestContext, make: (makeVideo: Awaited<ReturnType<typeof createTestApp>>['makeVideo'], videosDir: string) => void) {
  const ctx = await createTestApp(t);
  const { app, deps, videosDir, makeVideo } = ctx;
  deps.settings.update({ frameCount: 12, autoAnalyzePeople: false });
  make(makeVideo, videosDir);
  await app.inject({ method: 'POST', url: API.folders, payload: { path: videosDir } });
  const run = async (url: string) => {
    assert.equal((await app.inject({ method: 'POST', url, payload: {} })).statusCode, 200);
    await deps.jobs.idle();
  };
  await run(API.scan);
  await run(API.generate);
  const { items } = (await app.inject({ url: API.videos })).json<VideoListResult>();
  const post = (body: Buffer, type = 'image/png') => app.inject({ method: 'POST', url: API.searchVideos, payload: body, headers: { 'content-type': type } });
  return {
    ...ctx,
    run,
    post,
    video: (name: string) => items.find(({ fileName }) => fileName === name)!,
    /** 저장된 장면 중 하나를 원본에서 크게 캡처한다. 시험용 영상은 0.1초 사이에도 많이 바뀌어 다른 시각이면 결과가 흔들린다. */
    async capture(name: string): Promise<Frame> {
      const video = deps.videos.getMany(items.map(({ id }) => id)).find(({ fileName }) => fileName === name)!;
      const [frame] = await deps.frames.extractAt(video, [video.assets!.sprite!.timesSec[6]!], { size: 640 });
      return frame!;
    },
    async search(body: Buffer): Promise<ImageVideoResult> {
      const response = await post(body);
      assert.equal(response.statusCode, 200, response.body);
      return response.json<ImageVideoResult>();
    },
  };
}

const image = ({ width, height, data }: Frame) => sharp(data, { raw: { width, height, channels: 3 } });
const namesOf = ({ matches }: ImageVideoResult, kind: string) => matches.filter((match) => match.kind === kind).map(({ video }) => video.fileName).sort();

test('캡처한 장면이 든 영상을 사본까지 모두 찾고 무관한 영상은 일치로 내지 않는다', async (t) => {
  const ctx = await setup(t, (makeVideo) => {
    makeVideo('a.mp4', { source: 'testsrc2', seconds: 4 });
    makeVideo('a-small.mp4', { source: 'testsrc2', seconds: 4, args: ['-vf', 'scale=214:120', '-crf', '32'] });
    makeVideo('b.mp4', { source: 'testsrc', seconds: 4 });
    makeVideo('c.mp4', { source: 'smptebars', seconds: 4 });
  });
  const frame = await ctx.capture('a.mp4');
  const before = [readdirSync(ctx.deps.paths.dataDir), readdirSync(ctx.deps.paths.spritesDir), readdirSync(ctx.deps.paths.coversDir)];
  const changes = () => (ctx.deps.db.prepare('SELECT total_changes() AS n').get() as { n: number }).n;
  const written = changes();
  const result = await ctx.search(await image(frame).png().toBuffer());
  assert.deepEqual(namesOf(result, 'scene'), ['a-small.mp4', 'a.mp4']);
  assert.deepEqual([result.searched, result.skipped], [4, 0]);
  const own = result.matches.find(({ video }) => video.fileName === 'a.mp4')!;
  assert.equal(own.timeSec, frame.timeSec);
  assert.equal(changes(), written, 'DB에 쓰지 않는다');
  assert.deepEqual([readdirSync(ctx.deps.paths.dataDir), readdirSync(ctx.deps.paths.spritesDir), readdirSync(ctx.deps.paths.coversDir)], before, '파일을 남기지 않는다');

  const jpeg = await image(frame).resize(200).jpeg({ quality: 50 }).toBuffer();
  assert.deepEqual(namesOf(await ctx.search(jpeg), 'scene'), ['a-small.mp4', 'a.mp4'], '작게 다시 저장한 이미지');
  const bars = await image(frame).extend({ top: 80, bottom: 80, left: 30, right: 30, background: '#000' }).png().toBuffer();
  assert.deepEqual(namesOf(await ctx.search(bars), 'scene'), ['a-small.mp4', 'a.mp4'], '검은 테두리가 붙은 이미지');
});

test('검은 테두리가 든 영상은 화면 안쪽만 비교한다', async (t) => {
  const pad = ['-vf', 'scale=180:180,pad=320:180:70:0:black'];
  const ctx = await setup(t, (makeVideo) => {
    makeVideo('a.mp4', { source: 'testsrc2', seconds: 4, args: pad });
    makeVideo('b.mp4', { source: 'testsrc', seconds: 4, args: pad });
    makeVideo('c.mp4', { source: 'smptebars', seconds: 4, args: pad });
  });
  const frame = await ctx.capture('a.mp4');
  const whole = await ctx.search(await image(frame).png().toBuffer());
  assert.deepEqual(namesOf(whole, 'scene'), ['a.mp4']);
  for (const { video, similarity } of whole.matches) if (video.fileName !== 'a.mp4') assert.ok(similarity! < 0.8, `${video.fileName}: ${similarity}`);
  const inner = await image(crop(frame, { left: 70 / 320, top: 0, right: 250 / 320, bottom: 1 })).png().toBuffer();
  assert.deepEqual(namesOf(await ctx.search(inner), 'scene'), ['a.mp4'], '테두리를 뺀 이미지로도 찾는다');
});

test('일치한 영상과 같은 중복 묶음의 영상을 함께 준다', async (t) => {
  const ctx = await setup(t, (makeVideo) => {
    makeVideo('a.mp4', { source: 'testsrc2', seconds: 4 });
    makeVideo('b.mp4', { source: 'testsrc', seconds: 4 });
    makeVideo('gone.mp4', { source: 'smptebars', seconds: 4 });
  });
  const { db } = ctx.deps;
  const group = Number(db.prepare("INSERT INTO duplicate_groups (kind, created_at) VALUES ('similar', 1)").run().lastInsertRowid);
  for (const name of ['a.mp4', 'b.mp4', 'gone.mp4']) db.prepare('INSERT INTO duplicate_members VALUES (?, ?, 1, 0)').run(group, ctx.video(name).id);
  db.prepare("UPDATE videos SET status = 'missing' WHERE id = ?").run(ctx.video('gone.mp4').id);
  const result = await ctx.search(await image(await ctx.capture('a.mp4')).png().toBuffer());
  assert.deepEqual(result.matches.map(({ kind, video }) => [kind, video.fileName]), [['scene', 'a.mp4'], ['duplicate', 'b.mp4']]);
  assert.deepEqual([result.searched, result.skipped], [2, 0], '사라진 영상은 세지 않는다');
});

test('원본이 바뀌었거나 스프라이트가 없는 영상은 빼고 수를 알리며, 다시 만들면 찾는다', async (t) => {
  const ctx = await setup(t, (makeVideo, videosDir) => {
    const file = makeVideo('a.mp4', { source: 'testsrc2', seconds: 4 });
    copyFileSync(file, join(videosDir, 'b.mp4'));
    makeVideo('c.mp4', { source: 'smptebars', seconds: 4 });
  });
  const query = await image(await ctx.capture('a.mp4')).png().toBuffer();
  assert.deepEqual(namesOf(await ctx.search(query), 'scene'), ['a.mp4', 'b.mp4']);

  appendFileSync(join(ctx.videosDir, 'b.mp4'), 'x');
  await ctx.run(API.scan);
  // 스캔 뒤 자동으로 다시 만들었더라도 원본과 기록이 다른 상태를 확실히 만든다.
  ctx.deps.db.prepare('UPDATE frame_hashes SET source_mtime_ms = 1 WHERE video_id = ?').run(ctx.video('b.mp4').id);
  const stale = await ctx.search(query);
  assert.deepEqual([namesOf(stale, 'scene'), stale.searched, stale.skipped], [['a.mp4'], 2, 1]);

  await ctx.app.inject({ method: 'POST', url: API.generate, payload: { force: true } });
  await ctx.deps.jobs.idle();
  assert.deepEqual(namesOf(await ctx.search(query), 'scene'), ['a.mp4', 'b.mp4'], '새 스프라이트를 읽는다');

  const { sprite_file } = ctx.deps.db.prepare('SELECT sprite_file FROM video_assets WHERE video_id = ?').get(ctx.video('c.mp4').id) as { sprite_file: string };
  rmSync(join(ctx.deps.paths.spritesDir, sprite_file));
  assert.equal((await ctx.search(query)).skipped, 0, '이미 읽은 스프라이트는 다시 읽지 않는다');
  ctx.deps.db.prepare("UPDATE video_assets SET sprite_file = 'none.jpg' WHERE video_id = ?").run(ctx.video('c.mp4').id);
  const lost = await ctx.search(query);
  assert.deepEqual([lost.searched, lost.skipped], [2, 1], '읽지 못한 스프라이트가 있어도 나머지로 찾는다');
});

test('쓸 수 없는 이미지를 이해할 수 있는 문장으로 거부한다', async (t) => {
  const { app } = await createTestApp(t);
  const post = async (url: string, payload: Buffer | object, type: string) => {
    const response = await app.inject({ method: 'POST', url, payload, headers: { 'content-type': type } });
    return [response.statusCode, response.json<{ error: string }>().error] as const;
  };
  const flat = await sharp({ create: { width: 100, height: 100, channels: 3, background: '#336699' } }).png().toBuffer();
  const [status, error] = await post(API.searchVideos, flat, 'image/png');
  assert.equal(status, 422);
  assert.match(error, /한 가지 색/);
  const noise = await sharp(randomFillSync(Buffer.alloc(64 * 64)), { raw: { width: 64, height: 64, channels: 1 } }).png().toBuffer();
  const empty = await app.inject({ method: 'POST', url: API.searchVideos, payload: noise, headers: { 'content-type': 'image/png' } });
  assert.deepEqual(empty.json(), { matches: [], searched: 0, skipped: 0 }, '흑백 이미지, 영상이 없는 상태');
  for (const url of [API.searchVideos, API.searchPeople]) {
    assert.equal((await post(url, Buffer.from('not an image'), 'image/png'))[0], 400);
    assert.equal((await post(url, Buffer.from('GIF89a'), 'image/gif'))[0], 415);
    assert.equal((await post(url, { a: 1 }, 'application/json'))[0], 415);
    assert.equal((await post(url, Buffer.alloc(20 * 1024 * 1024 + 1), 'image/png'))[0], 413);
  }
});

const paint = (width: number, height: number, light: (x: number, y: number) => boolean): Frame => ({
  timeSec: 0, width, height, data: Buffer.from(Array.from({ length: width * height }, (_, i) => Array<number>(3).fill(light(i % width, Math.floor(i / width)) ? 200 : 3)).flat()),
});

test('검은 테두리만 자르고, 어두운 장면이나 한 장면에만 있는 테두리는 자르지 않는다', () => {
  const pillar = paint(100, 50, (x) => x >= 30 && x < 70);
  assert.deepEqual(borderOf(pillar), { left: 0.3, top: 0, right: 0.7, bottom: 1 });
  const cropped = crop(pillar, borderOf(pillar)!);
  assert.deepEqual([cropped.width, cropped.height, cropped.data.every((value) => value === 200)], [40, 50, true]);
  assert.equal(borderOf(paint(100, 50, () => true)), null);
  assert.equal(borderOf(paint(100, 50, () => false)), null);
  assert.equal(borderOf(paint(100, 50, (x) => x < 10)), null, '남는 곳이 너무 좁다');
  assert.deepEqual(commonBorder([pillar, paint(100, 50, () => false), paint(100, 50, (x) => x >= 25 && x < 60)]), { left: 0.25, top: 0, right: 0.7, bottom: 1 });
  assert.equal(commonBorder([pillar, paint(100, 50, () => true)]), null);
  assert.equal(commonBorder([]), null);
});
