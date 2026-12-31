import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Job, Person, PersonTrack, VideoItem } from '@tvm/shared';
import { mergeJobSnapshot } from '../../components/jobs.ts';
import { filterChoices, personLabel } from '../../components/person.ts';
import { emptiedTracks, foldFaces, mergeOrder, mergeQuestion, personVideos, summarizeFacesJob, visiblePeople } from './logic.ts';

const person = (id: number, patch: Partial<Person> = {}): Person => ({ id, name: null, confirmed: false, masked: false, videoCount: 1, faceCount: 10, cover: null, ...patch });
const ids = (people: readonly Person[]) => people.map(({ id }) => id);

const people = [
  person(1, { videoCount: 3 }),
  person(2, { masked: true }),
  person(3, { masked: true, name: '나' }),
  person(4, { masked: true, videoCount: 2 }),
  person(5),
  person(6, { name: '가' }),
];

test('이름 없는 마스크 인물은 켰을 때만 맨 뒤에 보여준다', () => {
  assert.deepEqual(ids(visiblePeople(people, 'all', false)), [1, 3, 4, 5, 6], '이름을 짓거나 합친 마스크 인물은 항상 보인다');
  assert.deepEqual(ids(visiblePeople(people, 'all', true)), [1, 3, 4, 5, 6, 2]);
  assert.deepEqual(ids(visiblePeople(people, 'named', true)), [3, 6]);
  assert.deepEqual(ids(visiblePeople(people, 'unnamed', false)), [1, 4, 5]);
});

test('표시 이름이나 번호를 검색하고 이름과 마스크 필터를 함께 적용한다', () => {
  const list = [...people, person(7, { name: '김Alice' })];
  assert.deepEqual(ids(visiblePeople(list, 'named', false, { search: ' 김AL ' })), [7]);
  assert.deepEqual(ids(visiblePeople(list, 'unnamed', false, { search: '김' })), []);
  assert.deepEqual(ids(visiblePeople(list, 'all', false, { search: '2' })), []);
  assert.deepEqual(ids(visiblePeople(list, 'all', true, { search: '2' })), [2]);
});

test('영상 수와 얼굴 수는 많은 순, 이름은 한글과 영문 순으로 정렬하고 방향을 바꾼다', () => {
  const list = [person(1, { videoCount: 4 }), person(2, { name: 'beta', faceCount: 0 }), person(3, { name: '나', faceCount: 30 }), person(4, { name: '가' }), person(5, { name: 'Alice' })];
  const sorted = (options: Parameters<typeof visiblePeople>[3]) => ids(visiblePeople(list, 'all', false, options));
  assert.deepEqual(sorted({ sort: 'videoCount' }), [1, 2, 3, 4, 5]);
  assert.deepEqual(sorted({ sort: 'videoCount', order: 'asc' }), [2, 3, 4, 5, 1]);
  assert.deepEqual(sorted({ sort: 'faceCount' }), [3, 1, 4, 5, 2]);
  assert.deepEqual(sorted({ sort: 'faceCount', order: 'asc' }), [2, 1, 4, 5, 3]);
  assert.deepEqual(sorted({ sort: 'name' }), [4, 3, 5, 2, 1]);
  assert.deepEqual(sorted({ sort: 'name', order: 'desc' }), [2, 5, 3, 4, 1]);
  assert.deepEqual(ids(list), [1, 2, 3, 4, 5]);
});

test('영상 필터에는 이름이 있거나 영상이 둘 이상인 인물만 넣는다', () => {
  assert.deepEqual(filterChoices(people).map(personLabel), ['가', '나', '인물 1', '인물 4']);
});

test('직접 지정으로 확정한 인물은 이름이나 대표 얼굴 없이도 필터에서 찾는다', () => {
  const tagged = person(7, { confirmed: true, faceCount: 0 });
  assert.deepEqual(filterChoices([tagged]).map(personLabel), ['인물 7']);
  assert.deepEqual(ids(visiblePeople([tagged], 'all', false)), [7]);
});

test('합칠 때 이름이 있는 쪽, 많이 나온 쪽을 남기고 사라지는 이름을 알린다', () => {
  const [plain, frequent, named, other] = [person(1), person(2, { videoCount: 2 }), person(3, { name: '가' }), person(4, { name: '나' })];
  assert.deepEqual(ids(mergeOrder([plain, frequent])), [2, 1]);
  assert.deepEqual(ids(mergeOrder([frequent, named])), [3, 2]);
  assert.deepEqual(ids(mergeOrder([person(9), person(8)])), [8, 9]);
  assert.match(mergeQuestion(named, other), /'나' 이름은 사라지고 '가'만/);
  assert.match(mergeQuestion(plain, other), /이름은 '나'이\(가\) 됩니다/);
  assert.doesNotMatch(mergeQuestion(named, plain), /이름은/);
});

test('자동으로 찾은 영상과 직접 지정한 영상을 한 번씩 파일명순으로 모으고, 비게 되는 등장을 찾는다', () => {
  const video = (id: number, fileName: string) => ({ id, fileName }) as VideoItem;
  const [ten, two, manual] = [video(7, '영상 10.mp4'), video(8, '영상 2.mp4'), video(9, '가.mp4')];
  const track = (id: number, item: VideoItem, faces: number[]) => ({ id, video: item, faces: faces.map((face) => ({ id: face })) }) as PersonTrack;
  const tracks = [track(1, ten, [1, 2]), track(2, two, [3]), track(3, ten, [4])];
  assert.deepEqual(
    personVideos({ tracks, manualVideos: [two, manual] }).map((item) => [item.video.id, item.tracks.map(({ id }) => id), item.manual]),
    [[9, [], true], [8, [2], true], [7, [1, 3], false]],
  );
  assert.deepEqual(emptiedTracks(tracks, new Set([1, 3])).map(({ id }) => id), [2]);
});

test('인물의 영상을 추가일이나 얼굴 수가 큰 것부터 늘어놓고, 같으면 파일명순으로 둔다', () => {
  const video = (id: number, fileName: string, addedAt: number) => ({ id, fileName, addedAt }) as VideoItem;
  const track = (id: number, item: VideoItem, faces: number) => ({ id, video: item, faces: Array.from({ length: faces }, (_, i) => ({ id: id * 10 + i })) }) as PersonTrack;
  const [a, b, c] = [video(1, 'a.mp4', 5), video(2, 'b.mp4', 9), video(3, 'c.mp4', 5)];
  const detail = { tracks: [track(1, a, 1), track(2, b, 2), track(3, a, 2)], manualVideos: [c] };
  const sorted = (sort: Parameters<typeof personVideos>[1]) => personVideos(detail, sort).map((item) => item.video.id);
  assert.deepEqual(sorted('addedAt'), [2, 1, 3]);
  assert.deepEqual(sorted('faceCount'), [1, 2, 3], '한 영상의 여러 등장은 합쳐서 센다');
});

test('접은 얼굴은 처음과 끝을 포함해 고르게 뽑고, 고른 얼굴과 대표 얼굴을 빠뜨리지 않는다', () => {
  const faces = Array.from({ length: 101 }, (_, id) => ({ id }));
  const folded = (limit: number, kept: number[] = []) => foldFaces(faces, limit, (id) => kept.includes(id)).map(({ id }) => id);
  assert.deepEqual(folded(5), [0, 25, 50, 75, 100]);
  assert.deepEqual(folded(5, [25, 26]), [0, 25, 26, 50, 75, 100]);
  assert.deepEqual(foldFaces(faces.slice(0, 5), 5, () => false).length, 5);
});

test('인물 분석 작업 상태를 요약하고 오래된 스냅샷의 상태 역행을 막는다', () => {
  const job = (id: string, patch: Partial<Job> = {}): Job => ({
    id, type: 'faces', label: '인물 분석', status: 'done', processed: 0, total: 0, message: null, error: null, createdAt: 0, finishedAt: 1, ...patch,
  });
  const running = job('run', { status: 'running', finishedAt: null });
  const queued = job('q', { status: 'queued', finishedAt: null });
  const failed = job('fail', { status: 'failed', error: '모델 오류' });
  const partial = job('part', { message: '분석 1, 실패 1, 인물 1명 (a.mp4: 오류)' });

  assert.equal(summarizeFacesJob([running]).active?.id, 'run');
  assert.equal(summarizeFacesJob([queued]).active?.id, 'q');
  assert.deepEqual(summarizeFacesJob([job('ok', { message: '분석 1, 실패 0, 인물 1명' })]), { active: null, problem: null });
  assert.deepEqual(summarizeFacesJob([failed]).problem, null, '작업 표시줄이 맨 앞 실패를 이미 보여준다');
  assert.deepEqual(summarizeFacesJob([running, failed]).problem, { id: 'fail', text: '인물 분석 실패: 모델 오류' });
  assert.deepEqual(summarizeFacesJob([partial]).problem, { id: 'part', text: '인물 분석: 분석 1, 실패 1, 인물 1명 (a.mp4: 오류)' });

  // SSE로 완료가 먼저 도착한 뒤 늦은 queued 응답이 들어와도 완료 상태를 유지한다.
  const done = job('fast', { status: 'done', finishedAt: 10 });
  const stale = job('fast', { status: 'queued', finishedAt: null });
  assert.equal(mergeJobSnapshot([done], stale)[0]!.status, 'done');
  assert.equal(mergeJobSnapshot([stale], done)[0]!.status, 'done');
});
