import { useQuery } from '@tanstack/react-query';
import type { Folder } from '@tvm/shared';
import { api } from '../../api/client.ts';
import { queryKeys } from '../../api/queries.ts';
import { GroupSelect } from '../../components/GroupSelect.tsx';
import { personLabel } from '../../components/person.ts';
import { PersonSelect } from '../../components/PersonSelect.tsx';
import { NO_PANEL_FILTERS, panelFilters, parseId, STATUS_LABELS, type Filters } from './query.ts';

interface Props {
  filters: Filters;
  folders: Folder[] | undefined;
  onChange: (patch: Partial<Filters>) => void;
}

/** 필터 버튼을 누르면 펼쳐지는 칸. 그룹 목록을 보는 중에는 그룹을 카드로 고르므로 그룹 선택란을 뺀다. */
export function FilterPanel({ filters, folders, onChange, withGroup }: Props & { withGroup: boolean }) {
  const { folderId, groupId, personId, status } = filters;
  const knownFolder = folderId === null || !folders || folders.some((folder) => folder.id === folderId);
  return (
    <div className="filter-panel" role="group" aria-label="필터">
      <label>
        폴더
        <select aria-label="폴더" value={folderId ?? ''} onChange={(event) => onChange({ folderId: parseId(event.target.value) })}>
          <option value="">모든 폴더</option>
          {folders?.map((folder) => (
            <option key={folder.id} value={folder.id}>
              {folder.path}
            </option>
          ))}
          {!knownFolder && <option value={folderId}>제거된 폴더</option>}
        </select>
      </label>
      {withGroup && (
        <label>
          그룹
          <GroupSelect value={groupId} onChange={(value) => onChange({ groupId: value })} />
        </label>
      )}
      <label>
        인물
        <PersonSelect value={personId} onChange={(value) => onChange({ personId: value })} />
      </label>
      <label>
        상태
        <select aria-label="상태" value={status ?? ''} onChange={(event) => onChange({ status: (event.target.value || null) as Filters['status'] })}>
          <option value="">모든 상태</option>
          {Object.entries(STATUS_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
    </div>
  );
}

/** 적용한 필터. 누르면 그 필터만 지운다. */
export function FilterChips({ filters, folders, onChange }: Props) {
  const { data: groups } = useQuery({ queryKey: queryKeys.groups, queryFn: api.groups, enabled: typeof filters.groupId === 'number' });
  const { data: people } = useQuery({ queryKey: queryKeys.people, queryFn: api.people, enabled: filters.personId !== null });
  const { folderId, groupId, personId, status } = filters;
  const active = panelFilters(filters);
  // 이름을 아직 받지 못했으면 종류만 보여준다.
  const labels: Record<(typeof active)[number], string> = {
    folderId: folders ? (folders.find(({ id }) => id === folderId)?.path ?? '제거된 폴더') : '폴더',
    groupId: groupId === 'none' ? '그룹 없음' : groups ? (groups.find(({ id }) => id === groupId)?.name ?? '삭제된 그룹') : '그룹',
    personId: personId === null ? '' : personLabel(people?.find(({ id }) => id === personId) ?? { id: personId, name: null }),
    status: status ? STATUS_LABELS[status] : '',
  };
  return (
    <>
      {active.map((key) => (
        <button key={key} className="chip" title={labels[key]} aria-label={`${labels[key]} 필터 지우기`} onClick={() => onChange({ [key]: null })}>
          <span>{labels[key]}</span> ×
        </button>
      ))}
      {active.length > 1 && <button className="plain" onClick={() => onChange(NO_PANEL_FILTERS)}>필터 모두 지우기</button>}
    </>
  );
}
