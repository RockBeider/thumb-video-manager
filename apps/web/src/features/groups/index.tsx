import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import type { Group } from '@tvm/shared';
import { api } from '../../api/client.ts';
import { invalidateGroups, queryKeys } from '../../api/queries.ts';
import { folderState } from './logic.ts';
import './groups.css';

const EXCLUDED_LIMIT = 500;

function ErrorMessage({ error }: { error: Error | null }) {
  return error && <p className="error" role="alert">{error.message}</p>;
}

export function GroupsPage() {
  const client = useQueryClient();
  const [name, setName] = useState('');
  const groups = useQuery({ queryKey: queryKeys.groups, queryFn: api.groups });
  const create = useMutation({
    mutationFn: api.addGroup,
    onSuccess: () => {
      setName('');
      return invalidateGroups(client);
    },
  });
  return (
    <div className="groups">
      <header className="page-head">
        <h1>그룹</h1>
        {groups.data && <span className="count">{groups.data.length.toLocaleString()}개</span>}
        <form className="end" onSubmit={(event) => { event.preventDefault(); create.mutate(name); }}>
          <input aria-label="새 그룹 이름" placeholder="새 그룹 이름" maxLength={50} value={name} onChange={(event) => setName(event.target.value)} />
          <button className="primary" disabled={!name.trim() || create.isPending}>그룹 만들기</button>
        </form>
      </header>
      <ErrorMessage error={create.error ?? groups.error} />
      {groups.isPending && <p className="hint">그룹을 불러오는 중입니다.</p>}
      {groups.data?.length === 0 && (
        <p className="empty hint">아직 그룹이 없습니다. 그룹을 만든 뒤 폴더를 지정하거나, 영상 화면에서 영상을 골라 넣으세요. 그룹을 바꾸거나 지워도 원본 파일은 그대로입니다.</p>
      )}
      <div className="group-cards">
        {groups.data?.map((group) => <GroupCard key={group.id} group={group} />)}
      </div>
    </div>
  );
}

function GroupCard({ group }: { group: Group }) {
  const client = useQueryClient();
  const [name, setName] = useState<string | null>(null);
  const [panel, setPanel] = useState<'folders' | 'excluded' | 'more' | null>(null);
  const onSuccess = () => invalidateGroups(client);
  const rename = useMutation({
    mutationFn: (value: string) => api.renameGroup(group.id, value),
    onSuccess: () => {
      setName(null);
      return onSuccess();
    },
  });
  const remove = useMutation({ mutationFn: () => api.removeGroup(group.id), onSuccess });
  const folder = useMutation({ mutationFn: (path: string) => api.setGroupFolder(group.id, path, false), onSuccess });
  const toggle = (next: 'folders' | 'excluded' | 'more') => setPanel((current) => (current === next ? null : next));

  return (
    <section aria-label={`그룹 ${group.name}`}>
      {name === null ? (
        <div className="row">
          <h2>{group.name}</h2>
          <span className="count">영상 {group.videoCount.toLocaleString()}개</span>
        </div>
      ) : (
        <form
          className="row"
          onSubmit={(event) => { event.preventDefault(); rename.mutate(name); }}
          onKeyDown={(event) => { if (event.key === 'Escape' && !event.nativeEvent.isComposing) setName(null); }}
        >
          <input autoFocus aria-label="그룹 이름" maxLength={50} value={name} onChange={(event) => setName(event.target.value)} />
          <button className="primary" disabled={!name.trim() || rename.isPending}>저장</button>
          <button type="button" onClick={() => setName(null)}>취소</button>
        </form>
      )}
      {group.folders.length > 0 && (
        <ul className="folders">
          {group.folders.map((path) => (
            <li key={path}>
              <span className="path">{path}</span>
              {panel === 'folders' && (
                <button aria-label={`${path} 지정 해제`} disabled={folder.isPending} onClick={() => folder.mutate(path)}>지정 해제</button>
              )}
            </li>
          ))}
        </ul>
      )}
      <div className="row">
        <Link className="button" to={`/?groupId=${group.id}`}>영상 보기</Link>
        <button aria-expanded={panel === 'folders'} onClick={() => toggle('folders')}>폴더 지정</button>
        {(group.excludedCount > 0 || panel === 'excluded') && (
          <button aria-expanded={panel === 'excluded'} onClick={() => toggle('excluded')}>제외한 영상 {group.excludedCount.toLocaleString()}개</button>
        )}
        <button className="more" aria-expanded={panel === 'more'} onClick={() => toggle('more')}>더 보기</button>
      </div>
      {panel === 'more' && (
        <div className="row more-actions">
          <button onClick={() => { rename.reset(); setPanel(null); setName(group.name); }}>이름 바꾸기</button>
          <button
            className="remove"
            disabled={remove.isPending}
            onClick={() => {
              if (window.confirm(`'${group.name}' 그룹을 지울까요?\n그룹에 지정한 내용만 사라지고 영상과 원본 파일은 그대로 남습니다.`)) remove.mutate();
            }}
          >
            지우기
          </button>
        </div>
      )}
      <ErrorMessage error={rename.error ?? remove.error ?? folder.error} />
      {panel === 'folders' && <FolderPicker group={group} />}
      {panel === 'excluded' && <Excluded group={group} />}
    </section>
  );
}

function FolderPicker({ group }: { group: Group }) {
  const client = useQueryClient();
  const tree = useQuery({ queryKey: queryKeys.folderTree, queryFn: api.folderTree });
  const change = useMutation({
    mutationFn: ({ path, included }: { path: string; included: boolean }) => api.setGroupFolder(group.id, path, included),
    onSuccess: () => invalidateGroups(client),
  });
  if (tree.data?.length === 0) {
    return <p className="hint">등록한 영상 폴더가 없습니다. <Link to="/settings">설정에서 폴더 등록하기</Link></p>;
  }
  return (
    <div className="panel">
      <p className="hint">고른 폴더의 하위 폴더와 나중에 추가되는 영상도 자동으로 들어갑니다.</p>
      {tree.isPending && <p className="hint">폴더를 불러오는 중입니다.</p>}
      <ErrorMessage error={tree.error ?? change.error} />
      <ul className="tree">
        {tree.data?.map((node) => {
          const state = folderState(group.folders, node.path);
          return (
            <li key={node.path} style={{ paddingInlineStart: node.depth * 20 }}>
              <label title={node.path}>
                <input
                  type="checkbox"
                  checked={state !== 'none'}
                  disabled={state === 'inherited' || change.isPending}
                  onChange={(event) => change.mutate({ path: node.path, included: event.target.checked })}
                />
                <span className="path">{node.name}</span>
                <span className="count">{node.videoCount.toLocaleString()}개{state === 'inherited' && ' · 상위 폴더로 포함됨'}</span>
              </label>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function Excluded({ group }: { group: Group }) {
  const client = useQueryClient();
  const query = { excludedFrom: group.id, sort: 'fileName', order: 'asc', limit: EXCLUDED_LIMIT } as const;
  const list = useQuery({ queryKey: [...queryKeys.videos, 'excluded', group.id], queryFn: () => api.videos(query) });
  const restore = useMutation({
    mutationFn: (videoIds: number[]) => api.setGroupVideos(group.id, videoIds, true),
    onSuccess: () => invalidateGroups(client),
  });
  return (
    <div className="panel">
      <p className="hint">지정한 폴더 안에 있지만 이 그룹에서 뺀 영상입니다.</p>
      {list.isPending && <p className="hint">영상을 불러오는 중입니다.</p>}
      <ErrorMessage error={list.error ?? restore.error} />
      {list.data?.total === 0 && <p className="hint">제외한 영상이 없습니다.</p>}
      {list.data && list.data.total > list.data.items.length && (
        <p className="hint">{list.data.total.toLocaleString()}개 중 앞의 {list.data.items.length.toLocaleString()}개만 보여줍니다.</p>
      )}
      <ul className="folders">
        {list.data?.items.map((video) => (
          <li key={video.id}>
            <span className="path" title={video.path}>{video.fileName}</span>
            <button disabled={restore.isPending} onClick={() => restore.mutate([video.id])}>다시 넣기</button>
          </li>
        ))}
      </ul>
    </div>
  );
}
