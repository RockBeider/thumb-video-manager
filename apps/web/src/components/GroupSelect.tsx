import { useQuery } from '@tanstack/react-query';
import type { GroupFilter } from '@tvm/shared';
import { api } from '../api/client.ts';
import { queryKeys } from '../api/queries.ts';

interface Props {
  value: GroupFilter | null;
  onChange: (value: GroupFilter | null) => void;
}

/** 목록을 그룹으로 거르는 선택란 */
export function GroupSelect({ value, onChange }: Props) {
  const { data: groups } = useQuery({ queryKey: queryKeys.groups, queryFn: api.groups });
  const known = typeof value !== 'number' || !groups || groups.some((group) => group.id === value);
  return (
    <select
      aria-label="그룹"
      value={value ?? ''}
      onChange={({ target }) => onChange(target.value === '' ? null : target.value === 'none' ? 'none' : Number(target.value))}
    >
      <option value="">모든 그룹</option>
      <option value="none">그룹 없음</option>
      {groups?.map((group) => (
        <option key={group.id} value={group.id}>
          {group.name} ({group.videoCount.toLocaleString()})
        </option>
      ))}
      {!known && <option value={value}>삭제된 그룹</option>}
    </select>
  );
}
