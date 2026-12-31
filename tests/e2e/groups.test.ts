import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { API, type Group, type Job, type VideoListResult } from '@tvm/shared';
import { launchBrowser, type Page } from './browser.ts';
import { ENCODE, startServer } from './fixtures.ts';

test('그룹에 폴더와 영상을 지정하고, 일부를 제외하고, 그룹으로 거른다', async (t) => {
  const server = await startServer();
  let page: Page | undefined;
  t.after(async () => {
    await page?.close();
    await server.close();
  });

  const { videosDir } = server;
  for (const dir of ['trip/2024', 'work']) mkdirSync(join(videosDir, dir), { recursive: true });
  const files = ['trip/beach.mp4', 'trip/2024/hill.mp4', 'work/talk.mp4', 'loose.mp4'];
  await Promise.all(
    files.map((file, i) =>
      server.ffmpeg('-f', 'lavfi', '-i', `testsrc2=s=320x180:r=10:d=${i + 2}`, '-vf', `hue=h=${i * 80}`, ...ENCODE, join(videosDir, file)),
    ),
  );
  // 그룹 안팎에 하나씩 있는 완전 일치 묶음
  copyFileSync(join(videosDir, 'trip/beach.mp4'), join(videosDir, 'work/beach-copy.mp4'));

  const post = async (path: string, body: object) => {
    const response = await fetch(server.url + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    assert.ok(response.ok, `${path}: ${response.status}`);
  };
  await server.deps.jobs.idle();
  server.deps.settings.update({ frameCount: 10, autoAnalyzePeople: false });
  await post(API.folders, { path: videosDir });
  await post(API.scan, {});
  await post(API.generate, {});
  await post(API.dedupe, {});
  await server.deps.jobs.idle();
  assert.ok((await server.get<Job[]>(API.jobs)).every((job) => job.status === 'done'));

  const browser = (page = await launchBrowser(server.root));
  const groupNamed = async (name: string) => (await server.get<Group[]>(API.groups)).find((group) => group.name === name)!;
  const cards = (...names: string[]) =>
    browser.waitFor(`카드 ${names.join(', ')}`, () =>
      browser.evaluate(
        (expected: string) => [...document.querySelectorAll('.card-name')].map((el) => el.textContent).sort().join() === expected,
        [...names].sort().join(),
      ),
    );
  /** React가 바꾼 값을 알아차리도록 선택란의 값을 바꾼다. */
  const choose = (css: string, label: string) =>
    browser.waitFor(`${css} "${label}"`, () =>
      browser.evaluate(
        (selector: string, text: string) => {
          const select = document.querySelector<HTMLSelectElement>(selector);
          const option = [...(select?.options ?? [])].find((item) => item.text.startsWith(text));
          if (!select || !option) return false;
          select.value = option.value;
          select.dispatchEvent(new Event('change', { bubbles: true }));
          return true;
        },
        css,
        label,
      ),
    );

  const step = async (name: string, run: () => Promise<void>) => {
    let failure: unknown;
    await t.test(name, async () => {
      try {
        await run();
        assert.deepEqual(browser.problems, [], '브라우저 콘솔 오류나 실패한 요청이 있습니다.');
      } catch (error) {
        failure = error;
        const file = join(tmpdir(), 'tvm-e2e-groups-failure.png');
        await browser.screenshot(file).then(() => console.error(`실패한 화면: ${file}`), () => {});
        throw error;
      }
    });
    if (failure) throw failure;
  };

  await step('그룹을 만들고 하위 폴더를 고르면 그 안의 영상이 모두 들어간다', async () => {
    await browser.goto(server.url);
    await browser.click({ css: '.topbar a', text: '그룹' });
    for (const name of ['여행', '회사']) {
      await browser.fill({ css: 'input[aria-label="새 그룹 이름"]' }, name);
      await browser.click({ css: 'button', text: '그룹 만들기' });
      await browser.find({ css: '.groups h2', text: name });
    }
    const card = 'section[aria-label="그룹 여행"]';
    await browser.click({ css: `${card} button`, text: '폴더 지정' });
    await browser.click({ css: `${card} .tree label`, text: 'trip' });
    await browser.find({ css: `${card} .count`, text: '영상 2개' });
    await browser.find({ css: `${card} .tree .count`, text: '상위 폴더로 포함됨' });
    assert.deepEqual((await groupNamed('여행')).folders, [join(videosDir, 'trip')]);
    await browser.click({ css: `${card} a`, text: '영상 보기' });
    await cards('beach.mp4', 'hill.mp4');
  });

  await step('보기 설정을 기억하고 검색 결과에 맞춰 그룹별 개수와 대표 영상을 보여준다', async () => {
    await choose('.view-options select', '크게');
    await browser.click({ css: '.view-options button', text: '그룹별 보기' });
    await browser.find({ css: '.group-card:has(img)', text: '영상 3개' });
    await browser.find({ css: '.group-card', text: '영상 0개' });
    await browser.goto(server.url);
    await browser.find({ css: '.group-card:has(img)', text: '영상 2개' });
    assert.equal(await browser.evaluate(() => document.querySelector<HTMLSelectElement>('.view-options select')?.value), 'large');
    await browser.fill({ css: '.toolbar input' }, 'hill');
    await browser.find({ css: '.group-card:has(img)', text: '영상 1개' });
    await browser.click({ css: '.group-card', text: '여행' });
    await cards('hill.mp4');
    assert.equal(await browser.evaluate(() => {
      const controls = document.querySelectorAll('.toolbar input, .toolbar select, .toolbar button, .toolbar .total');
      const centers = [...controls].map((el) => {
        const rect = el.getBoundingClientRect();
        return rect.top + rect.height / 2;
      });
      return Math.max(...centers) - Math.min(...centers) < 2;
    }), true, '그룹 안에서도 검색부터 스캔까지 한 줄로 정렬한다');
    await browser.click({ css: '.view-options button', text: '그룹 목록으로' });
    await browser.fill({ css: '.toolbar input' }, '');
    await browser.find({ css: '.group-card', text: '영상 3개' });
    await choose('.sort select', '파일 이름');
    await browser.click({ css: '.group-card', text: '그룹 없음' });
    await cards('talk.mp4', 'beach-copy.mp4', 'loose.mp4');
    assert.equal(await browser.evaluate(() => document.querySelector('.card-name')?.textContent), 'beach-copy.mp4');
    await browser.click({ css: '.page-head button', text: '선택' });
    await browser.click({ css: '.card', text: 'talk.mp4' });
    await browser.click({ css: '.view-options button', text: '그룹 목록으로' });
    await browser.click({ css: '.group-card', text: '여행' });
    await cards('beach.mp4', 'hill.mp4');
    await browser.find({ css: '.selection-bar strong', text: '1개 선택' });
    await browser.click({ css: '.selection-bar button', text: '선택 끝내기' });
    await browser.click({ css: '.view-options button', text: '영상별 보기' });
    await cards('beach.mp4', 'hill.mp4');
  });

  await step('상세 화면에서 폴더로 들어온 영상 하나만 제외한다', async () => {
    await browser.click({ css: '.card', text: 'hill.mp4' });
    await browser.find({ css: '.video-groups label', text: '폴더 지정으로 포함됨' });
    await browser.click({ css: '.video-groups label', text: '여행' });
    await browser.find({ css: '.video-groups label', text: '폴더 지정에서 제외함' });
    await browser.click({ css: '.detail-head button', text: '닫기' });
    await cards('beach.mp4');
  });

  await step('그룹 없는 영상을 골라 한꺼번에 넣고 뺀다', async () => {
    await choose('.toolbar select[aria-label="그룹"]', '그룹 없음');
    await cards('hill.mp4', 'talk.mp4', 'beach-copy.mp4', 'loose.mp4');
    await browser.click({ css: '.page-head button', text: '선택' });
    await browser.click({ css: '.selection-bar button', text: '모두 선택' });
    await browser.find({ css: '.selection-bar strong', text: '4개 선택' });
    for (const name of ['hill.mp4', 'loose.mp4']) await browser.click({ css: '.card', text: name });
    await browser.find({ css: '.selection-bar strong', text: '2개 선택' });
    assert.equal(await browser.evaluate(() => document.querySelector('.detail')), null, '고르는 중에는 상세를 열지 않는다');

    await choose('.selection-bar select', '회사');
    await browser.click({ css: '.selection-bar button', text: '그룹에 넣기' });
    await browser.find({ css: '.selection-bar [role=status]', text: "2개 영상을 '회사' 그룹에 넣었습니다." });
    await cards('hill.mp4', 'loose.mp4');

    await choose('.toolbar select[aria-label="그룹"]', '회사');
    await cards('talk.mp4', 'beach-copy.mp4');
    await browser.click({ css: '.card', text: 'talk.mp4' });
    await browser.click({ css: '.selection-bar button', text: '그룹에서 빼기' });
    await cards('beach-copy.mp4');
    await browser.click({ css: '.selection-bar button', text: '선택 끝내기' });
  });

  await step('중복 화면을 그룹으로 거르면 그룹 밖 영상을 표시한다', async () => {
    await browser.click({ css: '.topbar a', text: '중복' });
    await browser.find({ css: '.dup-group' });
    await choose('.dup-filters select', '회사');
    await browser.find({ css: '.dup-card', text: 'beach-copy.mp4' });
    // 같은 영상이 유사 영상 묶음에도 포함될 수 있으므로 복사본이 있는 완전 일치 묶음만 확인한다.
    const outside = () => browser.evaluate(() =>
      [...document.querySelectorAll('.dup-group[aria-label^="완전 일치"] .dup-card:has(.dup-pill-outside) h3')].map((el) => el.textContent),
    );
    await browser.waitFor('그룹 밖 표시', async () => (await outside()).join() === 'beach.mp4');
  });

  await step('제외한 영상을 다시 넣고, 그룹을 지워도 영상은 남는다', async () => {
    await browser.click({ css: '.topbar a', text: '그룹' });
    const card = 'section[aria-label="그룹 여행"]';
    await browser.click({ css: `${card} button`, text: '제외한 영상 1개' });
    await browser.click({ css: `${card} .panel button`, text: '다시 넣기' });
    await browser.find({ css: `${card} .count`, text: '영상 2개' });

    await browser.evaluate(() => { window.confirm = () => true; });
    await browser.click({ css: `${card} button`, text: '지우기' });
    await browser.waitFor('지워진 그룹', async () => !(await groupNamed('여행')));
    assert.equal((await server.get<VideoListResult>(API.videos)).total, 5);
    for (const file of files) assert.ok(existsSync(join(videosDir, file)), file);
  });
});
