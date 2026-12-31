import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { API, FACE_SHEET, type Job, type Person, type PersonDetail, type SystemStatus, type VideoListResult, type VideoPeople } from '@tvm/shared';
import { launchBrowser, type Page } from './browser.ts';
import { fakeFaces, makePeopleVideo } from './fake-faces.ts';
import { startServer } from './fixtures.ts';

test('인물을 합치고 나누고 이름을 지어 영상을 거른다', async (t) => {
  const server = await startServer({ faces: fakeFaces });
  let page: Page | undefined;
  t.after(async () => {
    await page?.close();
    await server.close();
  });
  await Promise.all([
    makePeopleVideo(server, 'one.mp4', [{ color: 'red' }]),
    makePeopleVideo(server, 'two.mp4', [{ color: 'red' }, { color: 'green', from: 6 }]),
    makePeopleVideo(server, 'three.mp4', [null, { color: 'red' }], 11),
    makePeopleVideo(server, 'four.mp4', [{ color: 'purple' }]),
    makePeopleVideo(server, 'mask-one.mp4', [{ color: 'blue', masked: true }]),
    makePeopleVideo(server, 'mask-two.mp4', [null, { color: 'blue', masked: true }], 11),
    makePeopleVideo(server, 'nobody.mp4', []),
  ]);
  const post = async (path: string, body: object) => {
    const response = await fetch(server.url + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    assert.ok(response.ok, `${path}: ${response.status}`);
  };
  server.deps.settings.update({ frameCount: 20 });
  await post(API.folders, { path: server.videosDir });
  // 기본값(autoAnalyzePeople: true)으로 스캔 후 인물 분석이 자동으로 이어진다.
  for (const path of [API.scan, API.generate]) await post(path, {});
  await server.deps.jobs.idle();
  const initialJobs = await server.get<Job[]>(API.jobs);
  assert.deepEqual(initialJobs.map((job) => job.type).sort(), ['faces', 'generate', 'scan']);
  for (const job of initialJobs) assert.equal(job.status, 'done', `${job.label}: ${job.error}`);

  const browser = (page = await launchBrowser(server.root));
  const people = () => server.get<Person[]>(API.people);
  const videoId = async (name: string) => (await server.get<VideoListResult>(API.videos)).items.find(({ fileName }) => fileName === name)!.id;
  /** 영상에 나온 인물. 여럿이면 많이 나온 순서다. */
  const peopleOf = async (name: string) => (await server.get<VideoPeople>(API.videoPeople(await videoId(name)))).people.map(({ person }) => person);
  const texts = (css: string, expected: string[]) =>
    browser.waitFor(`${css}: ${expected.join(', ')}`, () =>
      browser.evaluate((selector: string, joined: string) => [...document.querySelectorAll(selector)].map((el) => el.textContent).sort().join() === joined, css, [...expected].sort().join()),
    );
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
  /** 확인 창을 바로 승낙하고 물어본 내용을 모은다. */
  const acceptConfirms = () =>
    browser.evaluate(() => {
      const asked: string[] = [];
      Object.assign(window, { asked, confirm: (text: string) => asked.push(text) > 0 });
    });
  const asked = () => browser.evaluate(() => (window as unknown as { asked: string[] }).asked.splice(0));

  const step = async (name: string, run: () => Promise<void>) => {
    let failure: unknown;
    await t.test(name, async () => {
      try {
        await run();
        assert.deepEqual(browser.problems, [], '브라우저 콘솔 오류나 실패한 요청이 있습니다.');
      } catch (error) {
        failure = error;
        const file = join(tmpdir(), 'tvm-e2e-people-failure.png');
        await browser.screenshot(file).then(() => console.error(`실패한 화면: ${file}`), () => {});
        throw error;
      }
    });
    if (failure) throw failure;
  };

  const red = (await peopleOf('one.mp4'))[0]!;

  await step('많이 나온 순으로 보여주고 마스크 인물은 켰을 때만 보여준다', async () => {
    await browser.goto(server.url);
    await acceptConfirms();
    await browser.click({ css: '.topbar a', text: '인물' });
    await browser.find({ css: '.cards li:first-child', text: '영상 3개' });
    await browser.find({ css: '.filters [role=status]', text: '3명' });
    await browser.waitFor('160px로 보이는 선명한 얼굴 한 칸', () => browser.evaluate((stored: number) => {
      const image = document.querySelector<HTMLImageElement>('.cards li:first-child .face img');
      return image?.naturalWidth === stored && image.getBoundingClientRect().width === 160;
    }, FACE_SHEET.tileSize));
    assert.equal(await browser.evaluate(() => document.querySelectorAll('.cards .badge').length), 0);
    await browser.click({ css: '.filters label', text: '마스크 인물 2명 보기' });
    await browser.find({ css: '.filters [role=status]', text: '5명' });
    assert.equal(await browser.evaluate(() => document.querySelectorAll('.cards li:nth-last-child(-n+2) .badge').length), 2);
  });

  await step('이름을 짓고 이름으로 거른다', async () => {
    await browser.click({ css: '.cards li:first-child a' });
    await browser.click({ css: 'button', text: '이름 짓기' });
    await browser.fill({ css: 'input[aria-label="인물 이름"]' }, '빨강');
    await browser.click({ css: 'button', text: '저장' });
    await browser.find({ css: '.person h1', text: '빨강' });
    await browser.click({ css: '.person > a', text: '인물 목록으로' });
    await browser.click({ css: '.filters button', text: '이름 있음' });
    await browser.find({ css: '.filters [role=status]', text: '1명' });
    await texts('.cards strong', ['빨강']);
  });

  await step('인물을 검색하고 정렬한 뒤 상세 화면에서 돌아와도 조건이 유지된다', async () => {
    const search = { css: '.filters input[type=search]' };
    await browser.fill(search, '파랑');
    await browser.find({ css: '.people .empty', text: '검색 결과가 없습니다.' });
    await browser.fill(search, '빨');
    await browser.find({ css: '.filters [role=status]', text: '1명' });
    await choose('.filters select', '인식된 얼굴 수');
    await browser.find({ css: '.cards .count', text: '얼굴' });
    await choose('.filters select', '이름');
    await browser.click({ css: '.filters button', text: '오름차순' });
    await browser.click({ css: '.cards a', text: '빨강' });
    await browser.find({ css: '.person h1', text: '빨강' });
    await browser.evaluate(() => history.back());
    await browser.find({ css: '.filters button', text: '내림차순' });
    assert.equal(await browser.evaluate(() => document.querySelector<HTMLInputElement>('.filters input[type=search]')?.value), '빨');
    assert.equal(await browser.evaluate(() => document.querySelector<HTMLSelectElement>('.filters select')?.value), 'name');
    await browser.find({ css: '.filters button[aria-pressed=true]', text: '이름 있음' });
  });

  await step('상단 메뉴로 조건을 지우고, 한글을 조합해 입력해도 글자가 깨지지 않는다', async () => {
    const search = { css: '.filters input[type=search]' };
    const value = () => browser.evaluate(() => document.querySelector<HTMLInputElement>('.filters input[type=search]')?.value);
    await browser.click({ css: '.topbar a', text: '인물' });
    await browser.waitFor('빈 검색창', async () => (await value()) === '');
    await browser.compose(search, [['ㅃ', '빠', '빨'], ['ㄱ', '가', '강']]);
    await texts('.cards strong', ['빨강']);
    assert.equal(await value(), '빨강');
  });

  await step('제안에서 건너뛰고, 다른 사람과 같은 사람을 고른다', async () => {
    // 접히는 개수를 넘기도록 빨강을 나머지 영상에도 잠시 지정한다.
    const tagged = await Promise.all(['four.mp4', 'mask-one.mp4', 'mask-two.mp4', 'nobody.mp4'].map(videoId));
    for (const id of tagged) await post(API.videoPeople(id), { personId: red.id });
    await browser.click({ css: '.people a.button', text: '합치기 제안 2쌍' });
    await browser.find({ css: '.suggestion .side', text: '빨강' });
    assert.equal(await browser.evaluate(() => document.querySelectorAll('.suggestion .side:first-child .face').length), 6);
    const sides = () =>
      browser.evaluate(() =>
        Object.fromEntries([...document.querySelectorAll('.suggestion .side')].map((side) => [
          side.querySelector('a')!.textContent === '빨강' ? 'red' : 'other',
          [...side.querySelectorAll('.person-videos .name')].map((el) => el.textContent),
        ])),
      );
    const all = ['four.mp4', 'mask-one.mp4', 'mask-two.mp4', 'nobody.mp4', 'one.mp4', 'three.mp4', 'two.mp4'];
    await browser.find({ css: '.person-videos button', text: '영상 7개 모두 보기' });
    await browser.waitFor('상대 인물의 영상', async () => (await sides()).other?.length === 1);
    assert.deepEqual(await sides(), { red: all.slice(0, 6), other: ['four.mp4'] });
    assert.deepEqual(
      await browser.evaluate(() => {
        const link = [...document.querySelectorAll<HTMLAnchorElement>('.person-videos a')].find((el) => el.innerText.includes('four.mp4'))!;
        return [link.getAttribute('href'), link.target, link.querySelectorAll('img').length];
      }),
      [`/?video=${tagged[0]}`, '_blank', 1],
    );
    await browser.click({ css: '.person-videos button', text: '영상 7개 모두 보기' });
    await browser.waitFor('펼친 영상', async () => (await sides()).red?.length === 7);
    assert.deepEqual((await sides()).red, all);
    await browser.click({ css: '.person-videos button', text: '영상 접기' });
    await browser.waitFor('접은 영상', async () => (await sides()).red?.length === 6);
    for (const id of tagged) assert.ok((await fetch(server.url + API.videoPerson(id, red.id), { method: 'DELETE' })).ok);

    await browser.click({ css: '.answers button', text: '건너뛰기' });
    await browser.click({ css: 'button', text: '건너뛴 제안 다시 보기' });
    await browser.click({ css: '.answers button', text: '다른 사람' });
    await browser.find({ css: '.empty', text: '합칠 만한 인물이 없습니다' });
    await browser.click({ css: '[aria-label="제안 종류"] button', text: '마스크끼리 1' });
    await browser.click({ css: '.answers button', text: '같은 사람' });
    await browser.find({ css: '.empty', text: '합칠 만한 인물이 없습니다' });
    const [blue] = await peopleOf('mask-one.mp4');
    assert.deepEqual([blue!.videoCount, blue!.masked, blue!.confirmed], [2, true, true]);
    assert.deepEqual(await asked(), [], '이름이 사라지지 않으면 묻지 않는다');
  });

  await step('영상을 골라 새 인물로 나누고 다른 인물로 옮긴다', async () => {
    await browser.click({ css: '.people a', text: '인물 목록으로' });
    await browser.click({ css: '.cards a', text: '빨강' });
    await browser.waitFor('얼굴은 접히고 영상 커버만 나란히 보인다', () => browser.evaluate(() => {
      const cards = [...document.querySelectorAll('.person .video-card')];
      const [first, second] = cards.map((card) => card.getBoundingClientRect());
      return cards.length === 3 && first!.top === second!.top && first!.right < second!.left
        && cards.every((card) => card.querySelector<HTMLImageElement>('.thumb img')?.naturalWidth)
        && !document.querySelector('.video-faces, .edit-bar');
    }));
    assert.deepEqual(await browser.evaluate(() => [...document.querySelectorAll('.person .file')].map((el) => el.textContent)), ['one.mp4', 'three.mp4', 'two.mp4']);
    await browser.click({ css: '.person [aria-label="three.mp4 고르기"]' });
    await browser.click({ css: '.edit-bar button', text: '새 인물로 나누기' });
    await browser.find({ css: '.person .notice', text: '영상 1개를 새 인물' });
    await texts('.person .file', ['one.mp4', 'two.mp4']);
    const [split] = await peopleOf('three.mp4');
    assert.ok(split!.id !== red.id && split!.confirmed);

    await browser.click({ css: '.person [aria-label="one.mp4 고르기"]' });
    await browser.click({ css: '.edit-bar button', text: '다른 인물로 옮기기' });
    await browser.fill({ css: '.picker input' }, String(split!.id));
    await browser.click({ css: '.picker .cards button', text: `인물 ${split!.id}` });
    await browser.find({ css: '.person .notice', text: '옮겼습니다' });
    await texts('.person .file', ['two.mp4']);
    assert.equal((await peopleOf('one.mp4'))[0]!.id, split!.id);
    assert.deepEqual(await asked(), []);
  });

  await step('다른 인물과 합치고, 되돌릴 수 없다고 알린다', async () => {
    const [split] = await peopleOf('three.mp4');
    await browser.click({ css: 'button', text: '다른 인물과 합치기' });
    await browser.click({ css: '.picker .cards button', text: `인물 ${split!.id}` });
    await texts('.merge-person:first-child .name', ['two.mp4']);
    await texts('.merge-person:last-child .name', ['one.mp4', 'three.mp4']);
    await texts('.merge-list .path', ['one.mp4', 'two.mp4', 'three.mp4'].map((name) => join(server.videosDir, name)));
    await browser.waitFor('원본 얼굴 확대와 영상별 커버, 파일명, 경로 배치', () => browser.evaluate(() => {
      const width = (selector: string) => document.querySelector(selector)!.getBoundingClientRect().width;
      const rows = [...document.querySelectorAll('.merge-list li > a')];
      return width('.merge-person:first-child .face') > width('.merge-person:last-child .face')
        && rows[1]!.getBoundingClientRect().bottom <= rows[2]!.getBoundingClientRect().top
        && rows.every((row) => {
          const box = (selector: string) => row.querySelector(selector)!.getBoundingClientRect();
          return box('.thumb').right <= box('.name').left && box('.name').bottom <= box('.path').top;
        });
    }));
    assert.deepEqual(await asked(), []);
    await browser.click({ css: '.merge-person button', text: '다시 고르기' });
    await browser.fill({ css: '.picker input[type=search]' }, `인물 ${split!.id}`);
    await browser.click({ css: '.picker .cards button', text: `인물 ${split!.id}` });
    // 확인 창을 취소하면 아무것도 바뀌지 않고 미리보기가 남는다.
    const before = await people();
    await browser.evaluate(() => {
      const accept = window.confirm;
      window.confirm = (text) => {
        accept(text);
        window.confirm = accept;
        return false;
      };
    });
    await browser.click({ css: '.merge-person button.primary', text: '합치기' });
    assert.equal((await asked()).length, 1);
    assert.deepEqual(await people(), before);
    await browser.click({ css: '.merge-person button', text: '다시 고르기' });
    assert.equal(await browser.evaluate(() => document.querySelector<HTMLInputElement>('.picker input[type=search]')?.value), `인물 ${split!.id}`);
    await browser.click({ css: '.picker .cards button', text: `인물 ${split!.id}` });
    await browser.click({ css: '.merge-person button.primary', text: '합치기' });
    await browser.find({ css: '.person .notice', text: '합쳤습니다' });
    await texts('.person .file', ['one.mp4', 'two.mp4', 'three.mp4']);
    assert.match((await asked()).join(), /되돌릴 수 없지만, 나중에 영상 단위로 다시 나눌 수 있습니다/);
    assert.deepEqual((await people()).map(({ name, videoCount }) => [name, videoCount])[0], ['빨강', 3]);
  });

  await step('영상 상세를 같은 화면에서 열고, 닫으면 보던 카드로 돌아온다', async () => {
    const path = `/people/${red.id}`;
    const state = () => browser.evaluate(() => [location.pathname, new URLSearchParams(location.search).get('video'), document.querySelectorAll('.detail').length] as const);
    const id = String(await videoId('two.mp4'));
    await choose('.person .tabs select', '얼굴 많은 순');
    await browser.click({ css: '.person .video-card a', text: 'two.mp4' });
    await browser.find({ css: '.detail h2', text: 'two.mp4' });
    await browser.find({ css: '.detail .video-people a', text: '빨강' });
    assert.deepEqual(await state(), [path, id, 1]);
    assert.equal(await browser.evaluate(() => {
      const [list, detail] = ['.person-body', '.detail'].map((css) => document.querySelector(css)!.getBoundingClientRect());
      return list!.right <= detail!.left && Math.abs(detail!.right - document.querySelector('.tabs')!.getBoundingClientRect().right) < 1;
    }), true, '상세는 목록 옆에 나오고 화면 폭은 그대로다');
    await browser.click({ css: '.detail-head button', text: '닫기' });
    await browser.waitFor('닫힌 뒤 초점', () => browser.evaluate((video: string) => (document.activeElement as HTMLElement).dataset.video === video, id));
    assert.deepEqual(await state(), [path, null, 0]);
    await browser.click({ css: '.person .video-card a', text: 'one.mp4' });
    await browser.find({ css: '.detail h2', text: 'one.mp4' });
    await browser.evaluate(() => history.back());
    await browser.waitFor('뒤로 가기로 닫힘', async () => (await state())[2] === 0);
    // 하나를 고른 뒤에는 카드를 눌러도 상세를 열지 않고 고른다.
    await browser.click({ css: '.person [aria-label="one.mp4 고르기"]' });
    await browser.click({ css: '.person .video-card a', text: 'two.mp4' });
    await browser.find({ css: '.edit-bar strong', text: '영상 2개 선택' });
    assert.deepEqual(await state(), [path, null, 0]);
    await browser.click({ css: '.edit-bar button', text: '선택 해제' });
    assert.equal(await browser.evaluate(() => document.querySelector<HTMLAnchorElement>('.person > a')!.search.includes('videoSort')), false);
    await choose('.person .tabs select', '파일 이름순');
  });

  await step('얼굴 탭에서 얼굴을 빼고 되돌리고, 대표 얼굴을 바꾼다', async () => {
    const section = '.person .video-faces[aria-label="one.mp4 얼굴"]';
    const shown = () => browser.evaluate((css: string) => document.querySelectorAll(`${css} .face-button`).length, section);
    await browser.click({ css: '.person .tabs button', text: '얼굴' });
    await browser.find({ css: section, text: '얼굴 100개' });
    assert.ok([12, 13].includes(await shown()), '접으면 12개와 대표 얼굴만 보인다');
    await browser.click({ css: `${section} button`, text: '모두 보기' });
    await browser.waitFor('펼친 얼굴', async () => (await shown()) === 100);
    await browser.click({ css: `${section} .face-button:nth-child(2)` });
    await browser.click({ css: `${section} .face-button:nth-child(3)` });
    await browser.click({ css: `${section} button`, text: '접기' });
    assert.equal(await browser.evaluate((css: string) => document.querySelectorAll(`${css} .face-button[aria-pressed=true]`).length, section), 2, '접어도 고른 얼굴은 보인다');
    await browser.find({ css: '.edit-bar strong', text: '얼굴 2개 선택' });
    await browser.click({ css: '.edit-bar button', text: '얼굴 빼기' });
    await browser.find({ css: '.person .notice', text: '얼굴 2개를 뺐습니다.' });
    await browser.find({ css: section, text: '얼굴 98개' });
    await browser.click({ css: '.person .notice button', text: '되돌리기' });
    await browser.find({ css: section, text: '얼굴 100개' });

    const label = await browser.evaluate((css: string) => document.querySelector(`${css} .face-button:nth-child(4)`)!.getAttribute('aria-label'), section);
    await browser.click({ css: `${section} .face-button:nth-child(4)` });
    await browser.click({ css: '.edit-bar button', text: '대표 얼굴로 지정' });
    await browser.find({ css: '.person .notice', text: '대표 얼굴을 바꿨습니다.' });
    await browser.find({ css: `${section} .face-button[aria-label="${label}, 대표"]` });
    assert.deepEqual(await asked(), []);
  });

  await step('한 인물의 얼굴을 모두 빼면 알리고 목록으로 돌아간다', async () => {
    const [green] = (await peopleOf('two.mp4')).filter(({ name }) => name === null);
    await browser.click({ css: '.person > a', text: '인물 목록으로' });
    await browser.click({ css: '.cards a', text: `인물 ${green!.id}` });
    await browser.click({ css: '.person .tabs button', text: `얼굴 ${green!.faceCount}` });
    await browser.click({ css: '.video-faces button', text: '모두 보기' });
    await browser.evaluate(() => { for (const button of document.querySelectorAll<HTMLElement>('.face-button')) button.click(); });
    await browser.find({ css: '.edit-bar strong', text: `얼굴 ${green!.faceCount}개 선택` });
    await browser.click({ css: '.edit-bar button', text: '얼굴 빼기' });
    await browser.waitFor('인물 목록', () => browser.evaluate(() => location.pathname === '/people'));
    assert.match((await asked()).join(), /되돌릴 수 없습니다[^]*two\.mp4/);
    assert.ok(!(await people()).some(({ id }) => id === green!.id));
  });

  await step('영상 화면에서 인물로 거르고, 등장 시각을 누르면 그 장면이 보인다', async () => {
    await browser.click({ css: '.cards a', text: '빨강' });
    await browser.click({ css: '.person a', text: '영상 탭에서 보기' });
    await texts('.card-name', ['one.mp4', 'two.mp4', 'three.mp4']);
    assert.equal(await browser.evaluate(() => location.search), `?personId=${red.id}`);
    assert.equal(await browser.evaluate(() => {
      const centers = [...document.querySelectorAll('.toolbar input, .toolbar select, .toolbar button')].map((el) => {
        const rect = el.getBoundingClientRect();
        return rect.top + rect.height / 2;
      });
      return Math.max(...centers) - Math.min(...centers) < 2;
    }), true, '도구 막대는 한 줄이다');
    await browser.find({ css: '.chips .chip', text: '빨강' });
    await browser.click({ css: '.toolbar button', text: '필터 1' });
    await browser.fill({ css: '.toolbar input' }, 'two');
    await texts('.card-name', ['two.mp4']);
    await browser.fill({ css: '.toolbar input' }, '');
    await choose('.filter-panel select[aria-label="인물"]', '모든 인물');
    await texts('.card-name', ['one.mp4', 'two.mp4', 'three.mp4', 'four.mp4', 'mask-one.mp4', 'mask-two.mp4', 'nobody.mp4']);
    await choose('.filter-panel select[aria-label="인물"]', '빨강');

    await browser.click({ css: '.card', text: 'three.mp4' });
    await browser.find({ css: '.video-people a', text: '빨강' });
    await browser.click({ css: '.times button' });
    await browser.find({ css: '.times button[aria-pressed=true]' });
    const { items } = await server.get<VideoListResult>(`${API.videos}?search=three`);
    const { tracks } = await server.get<PersonDetail>(API.person(red.id));
    const start = tracks.find(({ video }) => video.fileName === 'three.mp4')!.faces[0]!.timeSec;
    const nearest = [...items[0]!.assets!.sprite!.timesSec.entries()].sort(([, a], [, b]) => Math.abs(a - start) - Math.abs(b - start))[0]![0];
    await browser.hover({ css: '.detail h2' });
    // 진행 막대의 폭으로 몇 번째 장면인지 안다.
    const width = await browser.evaluate(() => document.querySelector<HTMLElement>('.detail .preview .thumb-progress')?.style.width);
    assert.equal(width, `${((nearest + 1) / 20) * 100}%`);
    await browser.click({ css: '.times button' });
    await browser.waitFor('커버', () => browser.evaluate(() => !document.querySelector('.detail .preview .thumb-progress')));
  });

  await step('상세에서 분석을 제외하고 풀며, 여러 영상을 한꺼번에 제외한다', async () => {
    await browser.click({ css: '.video-people button', text: '분석에서 제외' });
    await browser.find({ css: '.video-people', text: '인물 분석에서 제외한 영상입니다.' });
    assert.match((await asked()).join(), /얼굴 데이터를 바로 지우고/);
    await texts('.card-name', ['one.mp4', 'two.mp4']);
    await browser.click({ css: '.video-people button', text: '제외 풀기' });
    await browser.find({ css: '.video-people', text: '아직 인물을 분석하지 않은 영상입니다.' });
    assert.match((await asked()).join(), /제외를 풀까요/);
    await browser.click({ css: '.detail-head button', text: '닫기' });

    // 체크박스를 누르지 않아도 Shift를 누른 채 카드를 누르면 고르기 시작한다.
    await browser.click({ css: '.card', text: 'one.mp4' }, { shift: true });
    await browser.click({ css: '.selection-bar button', text: '인물 분석에서 제외' });
    await browser.find({ css: '.action-area [role=status]', text: '1개 영상을 인물 분석에서 제외했습니다.' });
    await texts('.card-name', ['two.mp4']);
    assert.match((await asked()).join(), /고른 영상 1개를/);
  });

  await step('설정에서 자동 분석을 켜고 끄며, 인물 화면에서 직접 분석한다', async () => {
    const faceJobCount = async () => (await server.get<Job[]>(API.jobs)).filter((job) => job.type === 'faces').length;
    const waitFaces = (expected: number) =>
      browser.waitFor(
        `인물 분석 작업 ${expected}회 완료`,
        async () => {
          const jobs = (await server.get<Job[]>(API.jobs)).filter((job) => job.type === 'faces');
          return jobs.length >= expected && jobs.every((job) => job.status === 'done');
        },
        30_000,
      );

    await browser.click({ css: '.topbar a', text: '설정' });
    const autoToggle = '.settings input[name=autoAnalyzePeople]';
    await browser.find({ css: autoToggle });
    assert.equal(await browser.evaluate((sel: string) => document.querySelector<HTMLInputElement>(sel)?.checked, autoToggle), true);

    const beforeAuto = await faceJobCount();
    await makePeopleVideo(server, 'auto.mp4', [{ color: 'red' }]);
    await browser.click({ css: '.topbar a', text: '영상' });
    await browser.click({ css: '.page-head button.primary', text: '스캔' });
    await waitFaces(beforeAuto + 1);
    assert.equal((await server.get<VideoPeople>(API.videoPeople(await videoId('auto.mp4')))).state, 'done');

    await browser.click({ css: '.topbar a', text: '설정' });
    await browser.click({ css: autoToggle });
    await browser.click({ css: '.settings button', text: '설정 저장' });
    await browser.find({ css: '[role=status]', text: '현재 저장된 설정입니다.' });
    assert.equal(await browser.evaluate((sel: string) => document.querySelector<HTMLInputElement>(sel)?.checked, autoToggle), false);

    await makePeopleVideo(server, 'manual.mp4', [{ color: 'green' }]);
    await browser.click({ css: '.topbar a', text: '영상' });
    await browser.click({ css: '.page-head button.primary', text: '스캔' });
    await browser.waitFor(
      'manual.mp4 스캔 및 생성 완료',
      async () => {
        const items = (await server.get<VideoListResult>(API.videos)).items;
        return items.find((item) => item.fileName === 'manual.mp4')?.assets?.sprite ? true : false;
      },
      30_000,
    );
    await server.deps.jobs.idle();
    assert.equal(await faceJobCount(), beforeAuto + 1);
    assert.equal((await server.get<VideoPeople>(API.videoPeople(await videoId('manual.mp4')))).state, 'none');

    await browser.click({ css: '.topbar a', text: '인물' });
    await browser.click({ css: '.people button.primary', text: '인물 분석' });
    await waitFaces(beforeAuto + 2);
    assert.equal((await server.get<VideoPeople>(API.videoPeople(await videoId('manual.mp4')))).state, 'done');
  });

  await step('자동 등장에 직접 지정을 더하고 해제해도 시각은 남는다', async () => {
    await browser.goto(server.url + '/?video=' + await videoId('two.mp4'));
    await browser.click({ css: '.video-people button', text: '인물 직접 지정' });
    await browser.click({ css: '.picker .cards button', text: '빨강' });
    const row = '.person-times[aria-label="빨강"]';
    await browser.click({ css: row + ' button', text: '지정 해제' });
    await browser.waitFor('직접 지정 해제', () => browser.evaluate(() => !document.querySelector('.tag-actions')));
    await browser.click({ css: row + ' .times button' });
    await browser.find({ css: row + ' .times button[aria-pressed=true]' });
  });

  await step('얼굴 없는 영상에 두 인물을 지정하고 새로고침 후 필터와 인물 상세에서 찾는다', async () => {
    const url = server.url + '/?video=' + await videoId('nobody.mp4');
    await browser.goto(url);
    await browser.find({ css: '.video-people', text: '찾은 인물이 없습니다.' });
    await browser.click({ css: '.video-people button', text: '인물 직접 지정' });
    await browser.click({ css: '.picker .cards button', text: '빨강' });
    await browser.find({ css: '.person-times', text: '빨강' });
    await browser.click({ css: '.video-people button', text: '인물 직접 지정' });
    await browser.fill({ css: '.picker input' }, '해설자');
    await browser.click({ css: '.picker button', text: '새 인물로 만들어 지정' });
    await texts('.video-people a', ['빨강', '해설자']);
    await browser.goto(url);
    await texts('.video-people a', ['빨강', '해설자']);
    assert.equal(await browser.evaluate(() => document.querySelectorAll('.times button').length), 0);
    await browser.click({ css: '.video-people a', text: '해설자' });
    await browser.find({ css: '.person .video-card', text: 'nobody.mp4' });
    await browser.find({ css: '.person .video-card', text: '직접 지정' });
    assert.equal(await browser.evaluate(() => document.querySelectorAll('.video-card input, .video-card button').length), 0, '얼굴이 없으면 고르거나 펼칠 것이 없다');
    await browser.click({ css: '.person a', text: '영상 탭에서 보기' });
    await texts('.card-name', ['nobody.mp4']);
    await browser.click({ css: '.card', text: 'nobody.mp4' });
    await acceptConfirms();
    await browser.click({ css: '.person-times[aria-label="해설자"] button', text: '지정 해제' });
    assert.match((await asked()).join(), /마지막 지정/);
    await texts('.video-people a', ['빨강']);
    await texts('.card-name', []);
  });

  await step('설정에서 얼굴 데이터를 모두 지우고 영상과 제외 목록은 남긴다', async () => {
    await browser.click({ css: '.topbar a', text: '설정' });
    const card = '.settings section:has(button.remove):last-child';
    await browser.find({ css: `${card} .size`, text: 'B' });
    assert.ok((await server.get<SystemStatus>(API.status)).faceBytes > 0);
    await browser.click({ css: `${card} button`, text: '전체 삭제' });
    await browser.find({ css: `${card} [role=status]`, text: '얼굴 데이터를 모두 지웠습니다.' });
    await browser.find({ css: `${card} .size`, text: '0 B' });
    assert.match((await asked()).join(), /이전 DB 백업까지 사라지며 되돌릴 수 없습니다/);
    assert.deepEqual([await people(), readdirSync(server.deps.paths.facesDir)], [[], []]);
    assert.equal((await server.get<VideoListResult>(API.videos)).total, 9);
    assert.equal((await server.get<VideoPeople>(API.videoPeople(await videoId('one.mp4')))).state, 'excluded');
    await browser.click({ css: '.topbar a', text: '인물' });
    await browser.find({ css: '.empty', text: '아직 찾은 인물이 없습니다.' });
  });

  await step('얼굴 데이터가 0바이트여도 직접 지정만 생성하고 전체 삭제할 수 있다', async () => {
    await browser.goto(server.url + '/?video=' + await videoId('one.mp4'));
    await acceptConfirms();
    await browser.click({ css: '.video-people button', text: '인물 직접 지정' });
    await browser.fill({ css: '.picker input' }, '목소리');
    await browser.click({ css: '.picker button', text: '새 인물로 만들어 지정' });
    await texts('.video-people a', ['목소리']);
    await browser.click({ css: '.topbar a', text: '설정' });
    const card = '.settings section:has(button.remove):last-child';
    await browser.find({ css: card, text: '직접 지정 1건' });
    await browser.find({ css: card + ' .size', text: '0 B' });
    await browser.click({ css: card + ' button', text: '전체 삭제' });
    await browser.find({ css: card + ' [role=status]', text: '얼굴 데이터를 모두 지웠습니다.' });
    assert.deepEqual(await people(), []);
  });
});
