import type { Job, Person, PersonTrack, VideoItem } from '@tvm/shared';
import { isMaskedSingle, personLabel } from '../../components/person.ts';

/** 합치기 제안을 한 번에 보여주는 쌍의 수 */
export const SUGGESTION_COUNT = 30;

export type NameFilter = 'all' | 'named' | 'unnamed';
export type PeopleSort = 'videoCount' | 'faceCount' | 'name';
const names = new Intl.Collator('ko', { sensitivity: 'base', numeric: true });

interface ListOptions {
  search?: string;
  sort?: PeopleSort;
  order?: 'asc' | 'desc';
}

/** 목록에 보여줄 인물. 마스크 인물은 함께 보더라도 뒤로 보낸다. */
export function visiblePeople(people: readonly Person[], name: NameFilter, withMasked: boolean, options: ListOptions = {}): Person[] {
  const { search = '', sort, order = sort === 'name' ? 'asc' : 'desc' } = options;
  const word = search.trim().toLowerCase();
  const shown = people.filter((person) =>
    (name === 'all' || (person.name !== null) === (name === 'named')) &&
    (!word || personLabel(person).toLowerCase().includes(word)),
  );
  // 동점이면 서버 순서를 유지한다. 이름 없는 인물은 정렬 방향과 관계없이 뒤에 둔다.
  if (sort) {
    const direction = order === 'asc' ? 1 : -1;
    shown.sort((a, b) => {
      if (sort !== 'name') return direction * (a[sort] - b[sort]);
      if (a.name === null || b.name === null) return Number(a.name === null) - Number(b.name === null);
      return direction * names.compare(a.name, b.name);
    });
  }
  return [...shown.filter((person) => !isMaskedSingle(person)), ...(withMasked ? shown.filter(isMaskedSingle) : [])];
}

/** 순서를 지키면서 전체에서 고르게 count개를 뽑는다. */
export function spread<T>(items: readonly T[], count: number): T[] {
  if (items.length <= count) return [...items];
  return Array.from({ length: count }, (_, i) => items[Math.floor(((i + 0.5) * items.length) / count)]!);
}

export interface PersonVideo {
  video: VideoItem;
  tracks: PersonTrack[];
}

/** 한 영상의 등장 여러 개를 하나로 모은다. */
export function byVideo(tracks: readonly PersonTrack[]): PersonVideo[] {
  return [...Map.groupBy(tracks, ({ video }) => video.id).values()].map((list) => ({ video: list[0]!.video, tracks: list }));
}

/** 고른 얼굴을 빼면 얼굴이 하나도 남지 않는 등장. 서버가 등장을 지우므로 되돌릴 수 없다. */
export const emptiedTracks = (tracks: readonly PersonTrack[], faceIds: ReadonlySet<number>): PersonTrack[] =>
  tracks.filter(({ faces }) => faces.every(({ id }) => faceIds.has(id)));

/** 제안한 두 인물을 합칠 때 남길 쪽을 앞에 둔다. 이름이 있는 쪽, 많이 나온 쪽 순으로 고른다. */
export function mergeOrder([a, b]: readonly [Person, Person]): [Person, Person] {
  const rank = (person: Person) => [Number(person.name !== null), person.videoCount, -person.id] as const;
  const [x, y] = [rank(a), rank(b)];
  const diff = x.map((value, i) => value - y[i]!).find((value) => value !== 0) ?? 0;
  return diff >= 0 ? [a, b] : [b, a];
}

/** 영상별 분석 실패는 작업을 실패로 만들지 않고 결과 문구에만 남는다. */
export function hasFaceFailures(job: Job): boolean {
  return job.type === 'faces' && Number(/실패 (\d+)/.exec(job.message ?? '')?.[1] ?? 0) > 0;
}

export interface FacesJobSummary {
  active: Job | null;
  /** 공용 작업 표시줄에 나오지 않는 실패 또는 영상별 부분 실패. 가장 최근에 끝난 작업만 본다. */
  problem: { id: string; text: string } | null;
}

/** jobs는 최근 작업이 앞에 온다. */
export function summarizeFacesJob(jobs: readonly Job[]): FacesJobSummary {
  const active = jobs.find((job) => job.type === 'faces' && (job.status === 'running' || job.status === 'queued')) ?? null;
  const latest = jobs.find((job) => job.type === 'faces' && job.finishedAt !== null);
  let problem: FacesJobSummary['problem'] = null;
  if (latest?.status === 'failed' && latest !== jobs[0]) problem = { id: latest.id, text: `${latest.label} 실패: ${latest.error}` };
  else if (latest?.status === 'done' && hasFaceFailures(latest)) problem = { id: latest.id, text: `${latest.label}: ${latest.message}` };
  return { active, problem };
}

export function mergeQuestion(target: Person, other: Person): string {
  const lines = [`${personLabel(target)}에 ${personLabel(other)}을(를) 합칠까요?`];
  if (target.name !== null && other.name !== null) lines.push(`'${other.name}' 이름은 사라지고 '${target.name}'만 남습니다.`);
  else if (other.name !== null) lines.push(`이름은 '${other.name}'이(가) 됩니다.`);
  lines.push('합치기는 되돌릴 수 없지만, 나중에 영상 단위로 다시 나눌 수 있습니다.');
  return lines.join('\n');
}
