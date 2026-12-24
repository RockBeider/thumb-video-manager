import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createJobQueue } from '../../apps/server/src/core/jobs.ts';
import { launchBrowser, type Page } from './browser.ts';
import { startServer } from './fixtures.ts';

test('중복 검사 대기, 단계별 진행률, 완료 요약을 화면에 표시한다', async (t) => {
  const queue = createJobQueue();
  const start = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const server = await startServer({
    jobs: {
      ...queue,
      enqueue(type, label, run, key) {
        if (type !== 'dedupe') return queue.enqueue(type, label, run, key);
        return queue.enqueue(type, label, async (ctx) => {
          ctx.progress({ message: '유사 장면 비교 중', processed: 3, total: 4 });
          await finish.promise;
          await run(ctx);
        }, key);
      },
    },
  });
  let page: Page | undefined;
  t.after(async () => {
    start.resolve();
    finish.resolve();
    await page?.close();
    await server.close();
  });
  queue.enqueue('scan', '폴더 검사', () => start.promise);
  const browser = (page = await launchBrowser(server.root));
  await browser.goto(server.url);
  await browser.click({ css: '.topbar a', text: '중복' });
  await browser.click({ css: '.dup-header button', text: '중복 검사 시작' });
  await browser.find({ css: '.dup-banner', text: '중복 검사 대기 중' });
  await browser.find({ css: '.dup-banner progress:not([value])' });
  start.resolve();
  await browser.find({ css: '.dup-banner', text: '유사 장면 비교 중' });
  await browser.find({ css: '.dup-banner', text: '현재 단계 75% (3 / 4건)' });
  await browser.find({ css: '.dup-banner progress[value="3"][max="4"]' });
  finish.resolve();
  await browser.find({ css: '.dup-banner', text: '중복 검사 완료' });
  await browser.find({ css: '.dup-banner', text: '완전 일치 0묶음, 유사 0묶음' });
  assert.equal(await browser.evaluate(() => document.querySelector('.dup-banner progress') === null), true);
});
