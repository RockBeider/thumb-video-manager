import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { api } from '../../api/client.ts';
import { invalidateGroups, queryKeys } from '../../api/queries.ts';

interface Props {
  selected: ReadonlySet<number>;
  /** 현재 조건에 맞는 영상 수 */
  total: number | null;
  loading: boolean;
  error: Error | null;
  onSelectAll: () => void;
  onClear: () => void;
  onExit: () => void;
}

/** 여러 영상을 골라 그룹에 넣거나 빼는 막대 */
export function SelectionBar({ selected, total, loading, error, onSelectAll, onClear, onExit }: Props) {
  const client = useQueryClient();
  const groups = useQuery({ queryKey: queryKeys.groups, queryFn: api.groups });
  const [groupId, setGroupId] = useState<number | null>(null);
  const group = groups.data?.find(({ id }) => id === groupId) ?? groups.data?.[0];
  const change = useMutation({
    mutationFn: async ({ target, included }: { target: { id: number; name: string }; included: boolean }) => {
      const { changed } = await api.setGroupVideos(target.id, [...selected], included);
      if (!changed) return included ? `고른 영상은 이미 '${target.name}' 그룹에 있습니다.` : `고른 영상은 '${target.name}' 그룹에 없습니다.`;
      return `${changed.toLocaleString()}개 영상을 '${target.name}' 그룹${included ? '에 넣었습니다' : '에서 뺐습니다'}.`;
    },
    onSuccess: () => {
      onClear();
      return invalidateGroups(client);
    },
  });
  const blocked = !group || !selected.size || loading || change.isPending;
  const failure = error ?? change.error ?? groups.error;

  return (
    <div className="selection-bar" role="group" aria-label="영상 선택">
      <strong className="total">{selected.size.toLocaleString()}개 선택</strong>
      <button disabled={!total || loading} onClick={onSelectAll}>{loading ? '고르는 중' : '모두 선택'}</button>
      <button disabled={!selected.size || loading} onClick={onClear}>선택 해제</button>
      <span className="divider" />
      {groups.data?.length === 0 ? (
        <Link to="/groups">그룹 만들기</Link>
      ) : (
        <>
          <select aria-label="넣거나 뺄 그룹" value={group?.id ?? ''} onChange={(event) => setGroupId(Number(event.target.value))}>
            {groups.data?.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
          </select>
          <button className="primary" disabled={blocked} onClick={() => group && change.mutate({ target: group, included: true })}>그룹에 넣기</button>
          <button disabled={blocked} onClick={() => group && change.mutate({ target: group, included: false })}>그룹에서 빼기</button>
        </>
      )}
      <button className="end" onClick={onExit}>선택 끝내기</button>
      {failure ? (
        <p className="error" role="alert">{failure.message}</p>
      ) : (
        <p className="hint" role="status">{(!selected.size && change.data) || 'Shift를 누른 채 누르면 사이의 영상까지 고릅니다.'}</p>
      )}
    </div>
  );
}
