import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client.ts';
import { queryKeys } from '../api/queries.ts';
import { filterChoices, personLabel } from './person.ts';

interface Props {
  value: number | null;
  onChange: (value: number | null) => void;
}

/** 목록을 인물로 거르는 선택란. 분석한 인물이 없으면 나오지 않는다. */
export function PersonSelect({ value, onChange }: Props) {
  const { data: people } = useQuery({ queryKey: queryKeys.people, queryFn: api.people });
  if (!people?.length && value === null) return null;
  const choices = filterChoices(people ?? []);
  const current = people?.find(({ id }) => id === value);
  return (
    <select aria-label="인물" value={value ?? ''} onChange={({ target }) => onChange(target.value === '' ? null : Number(target.value))}>
      <option value="">모든 인물</option>
      {value !== null && !choices.some(({ id }) => id === value) && (
        <option value={value}>{current ? `${personLabel(current)} (${current.videoCount})` : people ? '없는 인물' : `인물 ${value}`}</option>
      )}
      {choices.map((person) => (
        <option key={person.id} value={person.id}>
          {personLabel(person)} ({person.videoCount.toLocaleString()})
        </option>
      ))}
    </select>
  );
}
