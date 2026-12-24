import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import type { VideoGroupState } from '@tvm/shared';
import { api } from '../../api/client.ts';
import { invalidateGroups, queryKeys } from '../../api/queries.ts';

const NOTES: Partial<Record<VideoGroupState, string>> = { folder: '폴더 지정으로 포함됨', excluded: '폴더 지정에서 제외함' };

/** 상세 화면에서 영상 하나의 그룹을 고른다. */
export function VideoGroups({ videoId }: { videoId: number }) {
  const client = useQueryClient();
  const groups = useQuery({ queryKey: [...queryKeys.videos, 'groups', videoId], queryFn: () => api.videoGroups(videoId) });
  const change = useMutation({
    mutationFn: ({ id, included }: { id: number; included: boolean }) => api.setGroupVideos(id, [videoId], included),
    onSuccess: () => invalidateGroups(client),
  });
  const error = change.error ?? groups.error;
  return (
    <section className="video-groups">
      <div className="section-head">
        <h3>그룹</h3>
        <Link to="/groups">그룹 관리</Link>
      </div>
      {groups.data?.length === 0 && <p className="hint">아직 만든 그룹이 없습니다.</p>}
      {groups.data?.map(({ id, name, state }) => (
        <label key={id}>
          <input
            type="checkbox"
            checked={state === 'video' || state === 'folder'}
            disabled={change.isPending}
            onChange={(event) => change.mutate({ id, included: event.target.checked })}
          />
          <span>{name}</span>
          {NOTES[state] && <small className="hint">{NOTES[state]}</small>}
        </label>
      ))}
      {error && <p className="error" role="alert">{error.message}</p>}
    </section>
  );
}
