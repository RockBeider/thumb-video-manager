import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { API, type Person } from '@tvm/shared';
import { launchBrowser, type Page } from './browser.ts';
import { fakeFaces, makePeopleVideo } from './fake-faces.ts';
import { makeScenes, startServer } from './fixtures.ts';

test('이미지를 고르거나 붙여넣거나 끌어다 놓아 영상과 인물을 찾는다', async (t) => {
  const server = await startServer({ faces: fakeFaces });
  let page: Page | undefined;
  t.after(async () => {
    await page?.close();
    await server.close();
  });
  const scene = await makeScenes(server, 'scene.mp4', { seed: 5, seconds: 20 });
  await Promise.all([
    server.ffmpeg('-i', scene, '-vf', 'scale=426:240', '-c:v', 'libx264', '-crf', '32', join(server.videosDir, 'scene-copy.mp4')),
    makeScenes(server, 'other.mp4', { seed: 9, seconds: 20 }),
    makePeopleVideo(server, 'two.mp4', [{ color: 'red' }, { color: 'green' }]),
  ]);
  const [sceneImage, peopleImage, textFile] = ['scene.png', 'people.png', 'note.gif'].map((name) => join(server.root, name)) as [string, string, string];
  await server.ffmpeg('-ss', '9.5', '-i', scene, '-frames:v', '1', sceneImage);
  await server.ffmpeg('-ss', '3', '-i', join(server.videosDir, 'two.mp4'), '-frames:v', '1', peopleImage);
  await server.ffmpeg('-i', peopleImage, textFile);

  const post = (path: string, body: object) =>
    fetch(server.url + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then((response) => assert.ok(response.ok, path));
  server.deps.settings.update({ frameCount: 40 });
  await post(API.folders, { path: server.videosDir });
  for (const path of [API.scan, API.generate]) await post(path, {});
  await server.deps.jobs.idle();
  assert.equal((await server.get<Person[]>(API.people)).length, 2);

  const browser = (page = await launchBrowser(server.root));
  const names = (heading: string) =>
    browser.evaluate((text: string) => {
      const title = [...document.querySelectorAll('.search h3')].find((el) => el.textContent!.startsWith(text));
      let list = title?.nextElementSibling;
      while (list && list.tagName !== 'UL') list = list.nextElementSibling;
      return [...(list?.querySelectorAll('.file') ?? [])].map((el) => el.textContent).sort().join();
    }, heading);
  /** 실제 끌어다 놓기와 붙여넣기처럼 파일이 든 이벤트를 보낸다. */
  const give = (kind: 'paste' | 'drop', file: string, type: string) =>
    browser.evaluate(
      (event: string, base64: string, mime: string) => {
        const data = new DataTransfer();
        data.items.add(new File([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], 'image', { type: mime }));
        const init = { bubbles: true, cancelable: true };
        const target = document.querySelector('.search')!;
        if (event === 'paste') target.dispatchEvent(new ClipboardEvent('paste', { ...init, clipboardData: data }));
        else for (const name of ['dragover', 'drop']) target.dispatchEvent(new DragEvent(name, { ...init, dataTransfer: data }));
      },
      kind,
      readFileSync(file).toString('base64'),
      type,
    );

  await browser.goto(server.url);
  await browser.click({ css: '.topbar a', text: '이미지 찾기' });
  await browser.find({ css: '.drop button', text: '이미지 고르기' });

  // 파일 고르기: 사본까지 찾고 얼굴이 없다고 알린다.
  await browser.chooseFile('.search input[type=file]', sceneImage);
  await browser.find({ css: '.search h3', text: '같은 장면이 있는 영상 2개' });
  assert.equal(await names('같은 장면'), 'scene-copy.mp4,scene.mp4');
  await browser.find({ css: '.search p', text: '얼굴을 찾지 못했습니다' });

  // 상세를 열고 뒤로 가기와 Esc로 닫아도 결과가 남는다.
  await browser.click({ css: '.video-result a', text: 'scene-copy.mp4' });
  await browser.find({ css: '.detail h2', text: 'scene-copy.mp4' });
  await browser.evaluate(() => history.back());
  await browser.waitFor('닫힌 상세', () => browser.evaluate(() => !document.querySelector('.detail') && location.pathname === '/search'));
  await browser.click({ css: '.video-result a', text: 'scene-copy.mp4' });
  await browser.find({ css: '.detail h2', text: 'scene-copy.mp4' });
  await browser.press('Escape');
  await browser.waitFor('Esc로 닫힌 상세', () => browser.evaluate(() => !document.querySelector('.detail')));
  await browser.find({ css: '.search h3', text: '같은 장면이 있는 영상 2개' });

  // 붙여넣기: 얼굴마다 인물을 보여주고, 인물 화면에 다녀와도 결과가 남는다.
  await give('paste', peopleImage, 'image/png');
  await browser.waitFor('얼굴 표시 2개', () => browser.evaluate(() => document.querySelectorAll('.face-box').length === 2));
  assert.equal(await browser.evaluate(() => document.querySelectorAll('.person-results .badge.likely').length), 2);
  // 두 가지 색뿐인 시험용 화면은 무늬가 없어 영상 일치 여부가 흔들리므로 비교를 마쳤는지만 본다.
  await browser.find({ css: '.search section[aria-label="영상"] .hint', text: '비교했습니다' });
  await browser.click({ css: '.person-results a' });
  await browser.find({ css: '.person-head h1' });
  await browser.evaluate(() => history.back());
  await browser.waitFor('돌아온 결과', () => browser.evaluate(() => document.querySelectorAll('.face-box').length === 2));

  // 쓸 수 없는 파일은 이유를 알리고 보던 결과를 남긴다.
  await give('paste', textFile, 'image/gif');
  await browser.find({ css: '.search .error', text: 'JPEG, PNG, WebP' });
  assert.equal(await browser.evaluate(() => document.querySelectorAll('.face-box').length), 2);

  await give('drop', sceneImage, 'image/png');
  await browser.find({ css: '.search h3', text: '같은 장면이 있는 영상 2개' });
  assert.equal(await browser.evaluate(() => document.querySelector('.search .error')), null);
  if (process.env.TVM_SHOT) await browser.screenshot(process.env.TVM_SHOT);

  await browser.click({ css: '.page-head button', text: '지우기' });
  await browser.find({ css: '.drop button', text: '이미지 고르기' });
  assert.deepEqual(browser.problems, []);
});
