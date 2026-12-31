import assert from 'node:assert/strict';
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { API, type DuplicateListResult, type Folder, type Job, type Settings, type VideoItem, type VideoListResult } from '@tvm/shared';
import { launchBrowser, type Page } from './browser.ts';
import { ENCODE, emptyRecycled, makeScenes, recycledFrom, startServer } from './fixtures.ts';

const FRAME_COUNT = 30;

test('폴더 등록부터 중복 영상 삭제까지 브라우저에서 진행한다', async (t) => {
  const server = await startServer();
  server.deps.settings.update({ autoAnalyzePeople: false });
  let page: Page | undefined;
  t.after(async () => {
    await page?.close();
    await emptyRecycled(server.root);
    await server.close();
  });

  const { videosDir } = server;
  const [clip, movie] = await Promise.all([
    makeScenes(server, 'clip.mp4', { seed: 1, seconds: 16 }),
    makeScenes(server, 'movie.mp4', { seed: 2, seconds: 40 }),
    makeScenes(server, 'other.mp4', { seed: 3, seconds: 38 }),
  ]);
  const small = ['-vf', 'scale=320:180', ...ENCODE];
  await Promise.all([
    server.ffmpeg('-i', clip, ...small, join(videosDir, 'clip-small.mp4')),
    server.ffmpeg('-ss', '5', '-i', movie, ...small, join(videosDir, 'movie-cut.mp4')),
  ]);
  copyFileSync(clip, join(videosDir, 'clip-copy.mp4'));
  writeFileSync(join(videosDir, 'broken.mp4'), 'not a video');
  const uploadFile = join(server.root, 'upload.png');
  await server.ffmpeg('-f', 'lavfi', '-i', 'color=red:s=640x360', '-frames:v', '1', uploadFile);

  const browser = (page = await launchBrowser(server.root));
  const videos = () => server.get<VideoListResult>(API.videos);
  const videoNamed = async (name: string): Promise<VideoItem> => {
    const video = (await videos()).items.find((item) => item.fileName === name);
    assert.ok(video, name);
    return video;
  };
  const jobDone = (type: Job['type']) =>
    browser.waitFor(
      `${type} 작업 완료`,
      async () => {
        const job = (await server.get<Job[]>(API.jobs)).find((item) => item.type === type);
        if (job?.status === 'failed' || job?.status === 'cancelled') throw new Error(`${job.label}: ${job.error}`);
        return job?.status === 'done' ? job : null;
      },
      60_000,
    );

  /** 단계가 실패하면 화면을 남기고 이후 단계를 진행하지 않는다. */
  const step = async (name: string, run: () => Promise<void>) => {
    let failure: unknown;
    await t.test(name, async () => {
      try {
        await run();
        assert.deepEqual(browser.problems, [], '브라우저 콘솔 오류나 실패한 요청이 있습니다.');
      } catch (error) {
        failure = error;
        const file = join(tmpdir(), 'tvm-e2e-failure.png');
        await browser.screenshot(file).then(() => console.error(`실패한 화면: ${file}`), () => {});
        throw error;
      }
    });
    if (failure) throw failure;
  };

  await step('설정 화면에서 장면 수를 바꾸고 폴더를 등록한다', async () => {
    await browser.goto(server.url);
    await browser.find({ css: '.empty', text: '등록된 폴더가 없습니다' });
    await browser.click({ css: 'a', text: '설정에서 폴더 등록하기' });

    await browser.fill({ css: 'input[name=frameCount]' }, String(FRAME_COUNT));
    await browser.click({ css: 'button', text: '설정 저장' });
    await browser.find({ css: '[role=status]', text: '현재 저장된 설정입니다.' });
    assert.equal((await server.get<Settings>(API.settings)).frameCount, FRAME_COUNT);

    await browser.fill({ css: 'input[aria-label="영상 폴더 경로"]' }, videosDir);
    await browser.click({ css: 'button', text: '등록' });
    await browser.find({ css: 'strong.path', text: videosDir });
    assert.deepEqual((await server.get<Folder[]>(API.folders)).map((folder) => folder.path), [videosDir]);
  });

  await step('스캔하면 목록에 커버가 나타난다', async () => {
    await browser.click({ css: '.topbar a', text: '영상' });
    await browser.click({ css: '.page-head button.primary', text: '스캔' });
    await jobDone('scan');
    const generated = await jobDone('generate');
    assert.equal(generated.message, '완료 6, 실패 0');

    await browser.find({ css: '.page-head .total', text: '7개' });
    await browser.waitFor('커버 6개', () =>
      browser.evaluate(() => [...document.querySelectorAll<HTMLImageElement>('.card img')].filter((image) => image.naturalWidth > 0).length === 6),
    );
    await browser.find({ css: '.card-problem', text: '읽기 실패' });
    assert.equal((await videoNamed('broken.mp4')).status, 'error');
    assert.equal((await videoNamed('clip.mp4')).assets?.sprite?.count, FRAME_COUNT);
  });

  await step('카드 위에서 마우스를 옮기면 그 시점의 장면이 보인다', async () => {
    const shownAt = async (ratio: number) => {
      await browser.hover({ css: '.card', text: 'movie.mp4' }, ratio);
      return browser.waitFor('스프라이트 장면', () =>
        browser.evaluate(() => {
          const tile = document.querySelector<HTMLElement>('.card .thumb-tile');
          return tile && { image: tile.style.backgroundImage, position: tile.style.backgroundPosition };
        }),
      );
    };
    const early = await shownAt(0.2);
    const late = await browser.waitFor('바뀐 장면', async () => {
      const shown = await shownAt(0.8);
      return shown.position !== early.position ? shown : null;
    });
    const { id } = await videoNamed('movie.mp4');
    assert.ok(late.image.includes(API.sprite(id)), late.image);
  });

  await step('미리보기 장면 수를 %로 줄이고 자동 넘김으로 바꾼다', async () => {
    const saveHover = async (fill: Record<string, string>, choose: Record<string, string>) => {
      await browser.click({ css: '.topbar a', text: '설정' });
      for (const [name, value] of Object.entries(choose)) {
        await browser.find({ css: `select[name=${name}]` });
        await browser.evaluate((name: string, value: string) => {
          const select = document.querySelector<HTMLSelectElement>(`select[name=${name}]`)!;
          select.value = value;
          select.dispatchEvent(new Event('change', { bubbles: true }));
        }, name, value);
      }
      for (const [name, value] of Object.entries(fill)) await browser.fill({ css: `input[name=${name}]` }, value);
      await browser.click({ css: 'button', text: '설정 저장' });
      await browser.find({ css: '[role=status]', text: '현재 저장된 설정입니다.' });
      await browser.click({ css: '.topbar a', text: '영상' });
    };
    const progress = () => browser.evaluate(() => document.querySelector<HTMLElement>('.card .thumb-progress')?.style.width ?? null);
    const card = { css: '.card', text: 'movie.mp4' };

    // 30장의 10%는 3장이므로 왼쪽 끝은 1/3, 오른쪽 끝은 3/3이다.
    await saveHover({ hoverAmount: '10' }, { hoverUnit: 'percent' });
    const saved = await server.get<Settings>(API.settings);
    assert.deepEqual([saved.hoverAmount, saved.hoverUnit, saved.hoverMode], [10, 'percent', 'scrub']);
    await browser.hover(card, 0.1);
    await browser.waitFor('첫 장면', async () => (await progress())?.startsWith('33.3'));
    await browser.hover(card, 0.9);
    await browser.waitFor('마지막 장면', async () => (await progress()) === '100%');

    await saveHover({ hoverIntervalSec: '0.3' }, { hoverMode: 'auto' });
    await browser.hover(card, 0.9);
    // 마우스를 움직이지 않아도 끝까지 넘어간 뒤 처음으로 돌아온다.
    for (const width of ['33.3', '66.6', '100', '33.3']) {
      await browser.waitFor(`자동 넘김 ${width}%`, async () => (await progress())?.startsWith(width));
    }
    await browser.hover({ css: '.topbar a', text: '설정' });
    await browser.waitFor('커버로 복귀', async () => (await progress()) === null);
  });

  await step('커버를 장면과 이미지로 바꾼다', async () => {
    const { id, assets } = await videoNamed('movie.mp4');
    const imageOf = async () => Buffer.from(await (await fetch(server.url + API.cover(id))).arrayBuffer());
    const auto = await imageOf();
    await browser.click({ css: '.card', text: 'movie.mp4' });

    const scenes = '.scenes[aria-label="전체 장면"] .scene';
    const target = assets!.sprite!.timesSec.findIndex((time) => time !== assets!.coverTimeSec);
    await browser.click({ css: `${scenes}:nth-child(${target + 1})` });
    await browser.find({ css: `${scenes}:nth-child(${target + 1})[aria-pressed=true]` });
    const picked = (await server.get<VideoItem>(API.video(id))).assets!;
    assert.equal(picked.coverSource, 'frame');
    assert.equal(picked.coverTimeSec, assets!.sprite!.timesSec[target]);
    assert.notDeepEqual(await imageOf(), auto);

    await browser.chooseFile('.detail input[type=file]', uploadFile);
    const uploaded = await browser.waitFor('올린 커버', async () => {
      const current = (await server.get<VideoItem>(API.video(id))).assets!;
      return current.coverSource === 'upload' ? current : null;
    });
    // 목록 카드와 상세 화면이 새 이미지를 보여주는지 확인한다.
    await browser.waitFor('화면에 반영된 새 커버', () =>
      browser.evaluate(
        (url: string) => ['.card', '.detail'].every((area) => document.querySelector<HTMLImageElement>(`${area} img[src="${url}"]`)?.naturalWidth),
        `${API.cover(id)}?v=${uploaded.version}`,
      ),
    );
    await browser.click({ css: '.detail button', text: '닫기' });
  });

  await step('중복 검사에서 같은 파일, 다시 인코딩한 사본, 잘린 사본을 찾는다', async () => {
    await browser.click({ css: '.topbar a', text: '중복' });
    await browser.click({ css: '.page-head button', text: '중복 검사 시작' });
    await jobDone('dedupe');
    await browser.waitFor('묶음 3개', () => browser.evaluate(() => document.querySelectorAll('.dup-group').length === 3));

    const { groups } = await server.get<DuplicateListResult>(API.duplicates);
    const found = groups.map(({ kind, members }) => `${kind}: ${members.map(({ video }) => video.fileName.replace('clip-copy', 'clip')).join(', ')}`);
    assert.deepEqual(found.sort(), ['exact: clip.mp4, clip.mp4', 'similar: clip.mp4, clip-small.mp4', 'similar: movie.mp4, movie-cut.mp4']);
  });

  await step('고른 영상만 휴지통을 거치지 않고 지운다', async () => {
    const cut = await videoNamed('movie-cut.mp4');
    const { groups } = await server.get<DuplicateListResult>(API.duplicates);
    const group = groups.find(({ members }) => members.some(({ video }) => video.id === cut.id))!;
    const area = `.dup-group[aria-label$="묶음 ${group.id}"]`;

    assert.equal(await browser.evaluate(() => document.querySelectorAll('.dup-check input:checked').length), 0);
    assert.equal(await browser.evaluate(() => document.querySelector('.dup-selection')), null, '고르기 전에는 삭제 버튼이 없다');
    // 묶음을 통째로 고르면 지울 수 없다.
    for (let i = 1; i <= group.members.length; i++) await browser.click({ css: `${area} .dup-card:nth-child(${i}) .dup-check` });
    await browser.find({ css: '.dup-selection .hint', text: '최소 1개 영상은 남겨 두세요' });
    assert.equal(await browser.evaluate(() => document.querySelector<HTMLButtonElement>('.dup-selection .danger')?.disabled), true);
    await browser.press('Escape');
    await browser.waitFor('풀린 선택', () => browser.evaluate(() => !document.querySelector('.dup-selection')));

    await browser.click({ css: `${area} button`, text: '대표 외 모두 선택' });
    await browser.find({ css: '.dup-selection strong', text: '영상 1개 선택' });
    await browser.click({ css: '.dup-selection button', text: '영구 삭제' });
    await browser.find({ css: 'dialog li', text: cut.path });
    await browser.find({ css: 'dialog', text: '앱에서 복구할 수 없습니다' });
    assert.equal(await browser.evaluate(() => document.querySelectorAll('dialog li').length), 1);
    await browser.click({ css: 'dialog button', text: '취소' });
    await browser.waitFor('닫힌 확인 창', () => browser.evaluate(() => !document.querySelector('dialog[open]')));
    assert.ok(existsSync(cut.path), '취소하면 파일을 지우지 않는다');
    assert.equal((await videos()).total, 7);

    await browser.click({ css: '.dup-selection button', text: '영구 삭제' });
    await browser.click({ css: 'dialog button', text: '영구 삭제' });
    await browser.find({ css: '.dup-outcome', text: '1개 영상' }, 30_000);
    assert.ok(
      await browser.evaluate(() => {
        const { top, bottom } = document.querySelector('.dup-outcome')!.getBoundingClientRect();
        return window.scrollY > 0 && top >= 0 && bottom <= window.innerHeight;
      }),
      '목록 아래쪽에서 삭제해도 결과가 보인다',
    );

    assert.deepEqual(await recycledFrom(server.root), []);
    const names = (await readdir(videosDir)).sort();
    assert.deepEqual(names, ['broken.mp4', 'clip-copy.mp4', 'clip-small.mp4', 'clip.mp4', 'movie.mp4', 'other.mp4']);
    assert.equal((await videos()).total, 6);
    await browser.waitFor('사라진 묶음', () => browser.evaluate(() => document.querySelectorAll('.dup-group').length === 2));
  });

  await step('생성물은 남은 영상의 것만 있다', async () => {
    const { coversDir, spritesDir } = server.deps.paths;
    assert.equal((await readdir(coversDir)).length, 5);
    assert.equal((await readdir(spritesDir)).length, 5);
    assert.ok(readFileSync(movie).length > 0);
  });
});
