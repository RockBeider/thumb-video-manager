import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { API, FFMPEG_DOWNLOAD_URL, type Job, type VideoListResult } from '@tvm/shared';
import { launchBrowser, type Page } from './browser.ts';
import { makeScenes, startServer } from './fixtures.ts';

test('ffmpeg가 없으면 설치를 안내하고, 이미지 저장 위치를 바꾼다', async (t) => {
  const server = await startServer();
  server.deps.settings.update({ autoAnalyzePeople: false, frameCount: 20 });
  const { PATH, USERPROFILE } = process.env;
  let page: Page | undefined;
  t.after(async () => {
    Object.assign(process.env, { PATH, USERPROFILE });
    await page?.close();
    await server.close();
  });
  await Promise.all([1, 2, 3].map((seed) => makeScenes(server, `${seed}.mp4`, { seed, seconds: 6 })));
  const tools = { ffmpeg: server.deps.ffmpeg.locate('ffmpeg')!, ffprobe: server.deps.ffmpeg.locate('ffprobe')! };
  const browser = (page = await launchBrowser(server.root));
  // 자동으로 찾는 두 곳(PATH, 사용자 폴더의 .stash)을 비워 ffmpeg가 없는 PC처럼 만든다.
  Object.assign(process.env, { PATH: '', USERPROFILE: server.root });

  const step = (name: string, run: () => Promise<void>) =>
    t.test(name, async () => {
      try {
        await run();
        assert.deepEqual(browser.problems.splice(0), [], '브라우저 콘솔 오류나 실패한 요청이 있습니다.');
      } catch (error) {
        await browser.screenshot(join(tmpdir(), 'tvm-e2e-setup-failure.png')).catch(() => {});
        throw error;
      }
    });
  const notices = () => browser.evaluate(() => document.querySelectorAll('.setup-notice').length);
  const shownCovers = () => browser.evaluate(() => [...document.querySelectorAll<HTMLImageElement>('.thumb img')].filter((img) => img.complete && img.naturalWidth > 0).length);
  const list = (dir: string) => readdirSync(dir).length;
  const { dataDir } = server.deps.paths;
  const outside = join(server.root, '새 위치');
  const root = join(outside, 'thumb-video-manager');

  await step('모든 화면에서 내려받을 주소를 알리고 설정에서 순서를 보여준다', async () => {
    await browser.goto(server.url);
    for (const menu of ['영상', '그룹', '인물', '중복']) {
      await browser.click({ css: '.topbar a', text: menu });
      await browser.find({ css: '.setup-notice', text: 'ffmpeg, ffprobe 실행 파일을 찾을 수 없어' });
    }
    assert.equal(await browser.evaluate(() => document.querySelector<HTMLAnchorElement>('.setup-notice a[target=_blank]')?.href), FFMPEG_DOWNLOAD_URL);
    await browser.evaluate(() => { window.confirm = () => true; });
    await browser.click({ css: '.setup-notice a', text: '설치 방법 보기' });
    await browser.find({ css: '.settings .guide li', text: '압축을 풀고' });
  });

  await step('복사한 경로를 그대로 붙여 넣어 저장하면 안내가 사라진다', async () => {
    await browser.fill({ css: 'input[name=ffmpegPath]' }, `"${tools.ffmpeg}"`);
    await browser.fill({ css: 'input[name=ffprobePath]' }, `"${tools.ffprobe}"`);
    await browser.click({ css: 'button', text: '설정 저장' });
    await browser.waitFor('안내 사라짐', async () => (await notices()) === 0);
    assert.equal(await browser.evaluate(() => document.querySelectorAll('.guide').length), 0);
    await browser.fill({ css: 'input[aria-label="영상 폴더 경로"]' }, server.videosDir);
    await browser.click({ css: 'button', text: '등록' });
    await browser.click({ css: '.topbar a', text: '영상' });
    await browser.click({ css: 'button', text: '스캔' });
    await browser.waitFor('커버 3개', async () => (await shownCovers()) === 3);
    await server.deps.jobs.idle();
  });

  await step('저장 위치를 바꾸면 이미지를 옮기고 그대로 보여준다', async () => {
    mkdirSync(outside);
    await browser.click({ css: '.topbar a', text: '설정' });
    await browser.find({ css: '[aria-label="이미지 저장 위치"] strong', text: dataDir });
    await browser.fill({ css: 'input[aria-label="새 저장 폴더 경로"]' }, outside);
    await browser.click({ css: 'button', text: '옮기기' });
    await browser.find({ css: '[aria-label="이미지 저장 위치"] [role=status]', text: '이미지 6개를 옮겼습니다.' });
    await browser.find({ css: '[aria-label="이미지 저장 위치"] strong', text: root });
    assert.deepEqual([list(join(root, 'covers')), list(join(root, 'sprites')), list(join(dataDir, 'covers'))], [3, 3, 0]);
    await browser.goto(server.url);
    await browser.waitFor('옮긴 커버 3개', async () => (await shownCovers()) === 3);
  });

  await step('저장 폴더가 분리되면 알리고 다시 만들지 않으며, 연결하면 그대로 쓴다', async () => {
    renameSync(outside, `${outside} 분리됨`);
    await browser.goto(`${server.url}/settings`);
    await browser.find({ css: '.setup-notice', text: '이미지 저장 폴더를 사용할 수 없습니다' });
    await browser.find({ css: '[aria-label="이미지 저장 위치"] button', text: '위치 바꾸기' }).catch(() => assert.fail('위치 바꾸기 버튼이 없습니다.'));
    await fetch(server.url + API.generate, { method: 'POST' });
    await server.deps.jobs.idle();
    assert.equal((await server.get<Job[]>(API.jobs))[0]!.status, 'failed');
    renameSync(`${outside} 분리됨`, outside);
    await browser.goto(server.url);
    await browser.waitFor('다시 연결한 커버 3개', async () => (await shownCovers()) === 3);
    assert.equal(await notices(), 0);
    assert.ok((await server.get<VideoListResult>(API.videos)).items.every(({ assets }) => assets?.coverSource === 'auto'));
  });

  await step('기본 위치로 되돌린다', async () => {
    await browser.goto(`${server.url}/settings`);
    await browser.evaluate(() => { window.confirm = () => true; });
    await browser.click({ css: 'button', text: '기본 위치로 되돌리기' });
    await browser.find({ css: '[aria-label="이미지 저장 위치"] small', text: '기본 위치' });
    assert.deepEqual([list(join(dataDir, 'covers')), readdirSync(outside).length], [3, 0]);
    await browser.screenshot(join(tmpdir(), 'tvm-e2e-setup.png'));
  });
});
