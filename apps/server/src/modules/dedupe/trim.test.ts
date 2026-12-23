import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { API, type DuplicateListResult, type Job } from '@tvm/shared';
import { createTestApp } from '../../core/testing.ts';

test('장면 전환 영상의 네 가지 잘린 사본을 원본별로 묶고 다른 영상은 제외한다', async (t) => {
  const { app, deps, videosDir } = await createTestApp(t);
  deps.settings.update({ frameCount: 30, similarityThreshold: 0.9, ffmpegConcurrency: 4 });
  const ENCODE = ['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p'];
  const TYPES = ['linear', 'radial', 'circular', 'spiral'];

  async function makeScenes(name: string, seed: number, seconds: number, speed: number): Promise<string> {
    const inputs: string[] = [];
    const labels: string[] = [];
    for (let t = 0, i = 0; t < seconds; i++) {
      const d = Math.min(seconds - t, 2 + ((seed * 7 + i * 5) % 8));
      inputs.push('-f', 'lavfi', '-i', `gradients=s=320x180:r=25:d=${d}:seed=${seed * 1000 + i}:n=${2 + (i % 6)}:type=${TYPES[i % 4]}:speed=${speed}`);
      labels.push(`[${i}:v]`);
      t += d;
    }
    const file = join(videosDir, name);
    const graph = `${labels.join('')}concat=n=${labels.length}:v=1[o]`;
    await deps.ffmpeg.run('ffmpeg', ['-v', 'error', '-y', ...inputs, '-filter_complex', graph, '-map', '[o]', ...ENCODE, file]);
    return file;
  }

  const cut = (source: string, name: string, args: string[]) =>
    deps.ffmpeg.run('ffmpeg', ['-v', 'error', '-y', ...args, '-i', source, '-vf', 'scale=240:134', ...ENCODE, join(videosDir, name)]);

  const seeds = [1, 5, 6, 12];
  const cuts = [['-ss', '5'], ['-ss', '13'], ['-t', '80'], ['-ss', '7', '-t', '74']];
  const expected = await Promise.all(seeds.map(async seed => {
    const name = `original-${seed}.mp4`;
    const source = await makeScenes(name, seed, 90, seed === 1 ? 0.03 : 0.0001);
    const copies = await Promise.all(cuts.map(async (args, index) => {
      const copy = `cut-${seed}-${index}.mp4`;
      await cut(source, copy, args);
      return copy;
    }));
    return [name, ...copies.sort()];
  }));
  await makeScenes('other-3.mp4', 3, 88, 0.03);
  await makeScenes('other-4.mp4', 4, 85, 0.0001);
  const folder = await app.inject({ method: 'POST', url: API.folders, payload: { path: videosDir } });
  assert.ok(folder.statusCode < 300, folder.body);
  for (const url of [API.scan, API.generate, API.dedupe]) {
    const response = await app.inject({ method: 'POST', url });
    assert.equal(response.statusCode, 200, response.body);
    await deps.jobs.idle();
    const job = deps.jobs.list().find(j => j.id === response.json<Job>().id);
    assert.equal(job?.status, 'done', JSON.stringify(job));
  }
  const { groups } = (await app.inject({ url: API.duplicates })).json<DuplicateListResult>();
  const actual = groups.map(group => {
    assert.equal(group.kind, 'similar');
    const [rep, ...others] = group.members.map(m => m.video.fileName);
    return [rep, ...others.sort()];
  });
  assert.deepEqual(actual.sort(), expected.sort());
});
