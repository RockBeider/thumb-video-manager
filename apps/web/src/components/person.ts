import type { Person } from '@tvm/shared';

/** 이름이 없으면 번호로 부른다. */
export const personLabel = ({ id, name }: Pick<Person, 'id' | 'name'>): string => name ?? `인물 ${id}`;

/** 마스크를 쓰고 한 영상에만 나온 이름 없는 인물. 수가 많고 자동으로 묶이지 않아 목록에서 따로 보여준다. */
export const isMaskedSingle = ({ masked, name, videoCount, confirmed }: Person): boolean => !confirmed && masked && name === null && videoCount < 2;

/** 필터로 고를 만한 인물. 이름이 있는 인물을 이름순으로 앞에 두고, 나머지는 많이 나온 순서를 지킨다. */
export function filterChoices(people: readonly Person[]): Person[] {
  const named = people.filter(({ name }) => name !== null).sort((a, b) => a.name!.localeCompare(b.name!, 'ko'));
  return [...named, ...people.filter(({ name, videoCount, confirmed }) => name === null && (confirmed || videoCount > 1))];
}
