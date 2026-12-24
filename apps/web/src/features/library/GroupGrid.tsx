import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import type { GroupFilter, VideoListQuery } from '@tvm/shared';
import { api } from '../../api/client.ts';
import { queryKeys } from '../../api/queries.ts';
import { VideoThumb } from '../../components/VideoThumb.tsx';
import { minCardWidth, type ThumbSize } from './layout.ts';

interface Props {
  query: VideoListQuery;
  size: ThumbSize;
  onOpen: (groupId: GroupFilter) => void;
}

export function GroupGrid({ query, size, onOpen }: Props) {
  const groups = useQuery({ queryKey: queryKeys.groups, queryFn: api.groups });
  const widths = {
    '--wide-card': `${minCardWidth(size, false)}px`,
    '--narrow-card': `${minCardWidth(size, true)}px`,
  } as CSSProperties;
  return (
    <section className="group-overview" aria-label="그룹 목록">
      <div className="section-head">
        <h2>그룹 목록</h2>
        <Link to="/groups">그룹 관리</Link>
      </div>
      {groups.error && (
        <div className="notice" role="alert">
          <span>그룹을 불러오지 못했습니다.</span>
          <button onClick={() => void groups.refetch()}>다시 시도</button>
        </div>
      )}
      <div className="group-grid" style={widths}>
        {groups.data?.map(({ id, name }) => (
          <GroupCard key={id} id={id} name={name} query={query} onOpen={onOpen} />
        ))}
        <GroupCard id="none" name="그룹 없음" query={query} onOpen={onOpen} />
      </div>
    </section>
  );
}

function GroupCard({ id, name, query, onOpen }: Omit<Props, 'size'> & { id: GroupFilter; name: string }) {
  const ref = useRef<HTMLButtonElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => setVisible(!!entry?.isIntersecting), { rootMargin: '300px' });
    observer.observe(ref.current!);
    return () => observer.disconnect();
  }, []);

  // 그룹이 겹치거나 검색 조건이 있어도 해당 그룹을 열었을 때와 같은 개수와 첫 영상을 쓴다.
  const params = { ...query, groupId: id, offset: 0, limit: 1 };
  const preview = useQuery({
    queryKey: [...queryKeys.videos, 'list', params, 'preview'],
    queryFn: () => api.videos(params),
    enabled: visible,
  });
  const first = preview.data?.items[0];
  return (
    <button className="group-card" ref={ref} onClick={() => onOpen(id)} title={name}>
      {first ? <VideoThumb key={first.id} video={first} /> : (
        <div className="thumb">
          <span className="thumb-empty">{preview.error ? '미리보기 실패' : preview.data ? '영상 없음' : '불러오는 중'}</span>
        </div>
      )}
      <div className="group-caption">
        <strong className="card-name">{name}</strong>
        <span className="card-meta">{preview.data && `영상 ${preview.data.total.toLocaleString()}개`}</span>
      </div>
    </button>
  );
}
