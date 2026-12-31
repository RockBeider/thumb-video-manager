import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { api } from '../../api/client.ts';
import { invalidateGroups, invalidatePeople, queryKeys } from '../../api/queries.ts';
import { EXCLUDE_NOTE } from './VideoPeople.tsx';

interface Props {
  selected: ReadonlySet<number>;
  /** 현재 조건에 맞는 영상 수 */
  total: number | null;
  loading: boolean;
  error: Error | null;
  /** 넣거나 뺄 그룹. 막대가 사라졌다 나와도 유지한다. */
  groupId: number | null;
  onGroup: (id: number) => void;
  onSelectAll: () => void;
  onClear: () => void;
  /** 동작을 마치면 결과 문구를 넘긴다. */
  onDone: (notice: string) => void;
}

/** 고른 영상을 그룹에 넣거나 빼고, 인물 분석에서 제외하는 막대. 하나라도 골랐을 때만 나온다. */
export function SelectionBar({ selected, total, loading, error, groupId, onGroup, onSelectAll, onClear, onDone }: Props) {
  const client = useQueryClient();
  const groups = useQuery({ queryKey: queryKeys.groups, queryFn: api.groups });
  const group = groups.data?.find(({ id }) => id === groupId) ?? groups.data?.[0];
  const change = useMutation({
    mutationFn: async ({ target, included }: { target: { id: number; name: string }; included: boolean }) => {
      const { changed } = await api.setGroupVideos(target.id, [...selected], included);
      if (!changed) return included ? `고른 영상은 이미 '${target.name}' 그룹에 있습니다.` : `고른 영상은 '${target.name}' 그룹에 없습니다.`;
      return `${changed.toLocaleString()}개 영상을 '${target.name}' 그룹${included ? '에 넣었습니다' : '에서 뺐습니다'}.`;
    },
    onSuccess: (notice) => {
      onDone(notice);
      return invalidateGroups(client);
    },
  });
  // 푸는 것은 상세 화면에서 하나씩만 할 수 있다. 일부러 제외한 영상이 한꺼번에 분석되는 실수를 막는다.
  const exclude = useMutation({
    mutationFn: async () => {
      const { changed } = await api.setPeopleExclusions([...selected], true);
      return changed ? `${changed.toLocaleString()}개 영상을 인물 분석에서 제외했습니다.` : '고른 영상은 이미 제외되어 있습니다.';
    },
    onSuccess: (notice) => {
      onDone(notice);
      return invalidatePeople(client);
    },
  });
  const run = (action: () => void) => {
    // 앞선 동작의 오류가 남지 않게 한다.
    change.reset();
    exclude.reset();
    action();
  };
  const busy = loading || change.isPending || exclude.isPending;
  const blocked = !group || busy;
  const failure = error ?? change.error ?? exclude.error ?? groups.error;

  return (
    <>
      {failure && <p className="error" role="alert">{failure.message}</p>}
      <div className="selection-bar" role="group" aria-label="고른 영상">
        <strong>영상 {selected.size.toLocaleString()}개 선택</strong>
        <button disabled={!total || busy} onClick={onSelectAll}>{loading ? '고르는 중' : '모두 선택'}</button>
        {groups.data?.length === 0 ? (
          <Link to="/groups">그룹 만들기</Link>
        ) : (
          <>
            <select aria-label="넣거나 뺄 그룹" value={group?.id ?? ''} onChange={(event) => onGroup(Number(event.target.value))}>
              {groups.data?.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
            </select>
            <button disabled={blocked} onClick={() => group && run(() => change.mutate({ target: group, included: true }))}>그룹에 넣기</button>
            <button disabled={blocked} onClick={() => group && run(() => change.mutate({ target: group, included: false }))}>그룹에서 빼기</button>
          </>
        )}
        <button
          disabled={busy}
          onClick={() => {
            if (window.confirm(`고른 영상 ${selected.size.toLocaleString()}개를 인물 분석에서 제외할까요?\n${EXCLUDE_NOTE}`)) run(() => exclude.mutate());
          }}
        >
          인물 분석에서 제외
        </button>
        <button className="end" disabled={busy} onClick={onClear}>선택 해제</button>
      </div>
    </>
  );
}
