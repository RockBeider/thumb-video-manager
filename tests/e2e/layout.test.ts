import assert from 'node:assert/strict';
import { test } from 'node:test';
import { launchBrowser, type Page } from './browser.ts';
import { startServer } from './fixtures.ts';

const MENUS: [string, string][] = [['영상', '영상'], ['그룹', '그룹'], ['인물', '인물'], ['중복', '중복 영상'], ['이미지 찾기', '이미지 찾기'], ['설정', '설정']];

test('메뉴를 옮겨도 화면 폭과 제목 위치가 같고, 작업 표시가 화면을 밀지 않는다', async (t) => {
  const release = Promise.withResolvers<void>();
  const server = await startServer();
  let page: Page | undefined;
  t.after(async () => {
    release.resolve();
    await page?.close();
    await server.close();
  });
  const browser = (page = await launchBrowser(server.root));
  await browser.goto(server.url);

  const measure = async (menu: string, title: string) => {
    await browser.click({ css: '.topbar a', text: menu });
    await browser.find({ css: 'main h1', text: title });
    return browser.evaluate(() => {
      const content = document.querySelector('main > *')!.getBoundingClientRect();
      const heading = document.querySelector('main h1')!.getBoundingClientRect();
      return { left: content.left, width: content.width, titleLeft: heading.left, titleTop: heading.top + window.scrollY };
    });
  };
  const all = async () => {
    const boxes = [];
    for (const [menu, title] of MENUS) boxes.push({ menu, ...(await measure(menu, title)) });
    return boxes;
  };

  const boxes = await all();
  const { menu: _, ...expected } = boxes[0]!;
  assert.ok(expected.width > 1200, '넓은 창의 폭을 모두 쓴다');
  for (const { menu, ...box } of boxes) assert.deepEqual(box, expected, menu);

  // 내용이 길어 스크롤 막대가 생겨도 그대로다.
  await browser.evaluate(() => { document.body.style.minHeight = '3000px'; });
  for (const { menu, ...box } of await all()) assert.deepEqual(box, expected, `스크롤 막대가 있을 때 ${menu}`);

  server.deps.jobs.enqueue('scan', '시험 작업', async (ctx) => {
    ctx.progress({ processed: 1, total: 4 });
    await release.promise;
  });
  await browser.find({ css: '.topbar .jobbar', text: '1 / 4' });
  for (const { menu, ...box } of await all()) assert.deepEqual(box, expected, `작업 중일 때 ${menu}`);
  assert.deepEqual(browser.problems, []);
});
